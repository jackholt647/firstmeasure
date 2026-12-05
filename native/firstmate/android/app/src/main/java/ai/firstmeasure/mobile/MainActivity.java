package ai.firstmeasure.mobile;

import android.app.AlertDialog;
import android.content.*;
import android.graphics.Bitmap;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.*;
import org.json.JSONObject;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.*;
import java.net.URL;
import java.net.HttpURLConnection;
import java.util.*;
import java.util.concurrent.*;

public class MainActivity extends ComponentActivity {
    // Development tools (README "Development tools"): a shake opens the portal's dev tray and the page can capture
    // the web view for an issue. Development builds only; production neither reports nor answers them.
    static final boolean DEV_TOOLS = "development".equals(BuildConfig.FLAVOR);
    private SensorManager sensors;
    private SensorEventListener shakeListener;
    private WebView web;
    private LinearLayout root;
    // GP-270: the bars as the app has them, read before the page first asks for black ones.
    private BarStrips barStrips;
    private boolean barsLightStatus,barsLightNavigation;
    private int barsStatusColor,barsNavigationColor;
    private NativeCameraController nativeCamera;
    private String nativeCameraSession="";
    private Runnable pendingNativeCamera;
    private NativeCameraController.Reply pendingNativeReply;
    private final ActivityResultLauncher<String> nativeCameraPermission=registerForActivityResult(new ActivityResultContracts.RequestPermission(),granted->{
        Runnable open=pendingNativeCamera;NativeCameraController.Reply reply=pendingNativeReply;pendingNativeCamera=null;pendingNativeReply=null;
        if(open==null)return;
        if(granted&&this.policy.trusted(web.getUrl()))open.run();else reply.complete(null,"camera_permission_denied");
    });
    private final OriginPolicy policy = new OriginPolicy(BuildConfig.PORTAL_ORIGIN);
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    // Offline uploads touch files; they run in order on their own thread so a long download cannot hold them up.
    private final ExecutorService offlineIo = Executors.newSingleThreadExecutor();
    private OfflineUploads uploads;
    // Location tracking while clocked in (README "Location tracking"); its files share the offline thread.
    private LocationTracking tracking;
    private JavaScriptReplyProxy locationReply;
    private String locationRequestId,locationLevel;
    private final ActivityResultLauncher<String[]> locationPermission=registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(),result->locationAnswered());
    private FrameLayout cameraHost;
    private View offlineScreen;
    private TextView offlineMessage;
    private String failedUrl;
    private boolean loadFailed,networkValidated;
    private long lastAutomaticRetry;
    private ConnectivityManager.NetworkCallback networkCallback;
    private Runnable photosGranted,photosDenied;
    private final ActivityResultLauncher<String> photosPermission=registerForActivityResult(new ActivityResultContracts.RequestPermission(),granted->{
        Runnable next=granted?photosGranted:photosDenied;photosGranted=null;photosDenied=null;
        if(next!=null)next.run();
    });
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private PermissionRequest audioRequest;
    private PermissionRequest cameraRequest;
    private final ActivityResultLauncher<String> cameraPermission = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
        PermissionRequest request=cameraRequest;cameraRequest=null;
        if(request==null)return;
        if(granted && policy.trusted(request.getOrigin().toString()) && policy.trusted(web.getUrl()))request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});else request.deny();
    });
    private final ActivityResultLauncher<String> microphone = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
        PermissionRequest request=audioRequest;audioRequest=null;
        if(request==null)return;
        if(granted && policy.trusted(request.getOrigin().toString()) && policy.trusted(web.getUrl()))request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});else request.deny();
    });
    private final Set<String> inflight = new HashSet<>();
    private String authVerifier,authState;
    private String pendingNotificationId;
    private JavaScriptReplyProxy pushReply;
    private String pushRequestId;
    private final ActivityResultLauncher<String> notificationPermission = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
        if (pushReply == null) return;
        JavaScriptReplyProxy reply = pushReply; String id = pushRequestId;
        pushReply = null; pushRequestId = null;
        if (granted) requestPushToken(reply, id);
        else respond(reply, id, new JSONObject(), null);
    });
    private final ActivityResultLauncher<Intent> picker = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
        Uri[] files = null;
        if (result.getResultCode() == RESULT_OK) {
            Intent data = result.getData();
            if (data != null && data.getClipData() != null) {
                ClipData clips=data.getClipData(); files=new Uri[clips.getItemCount()];
                for(int i=0;i<files.length;i++) files[i]=clips.getItemAt(i).getUri();
            } else if (data != null && data.getData() != null) files=new Uri[]{data.getData()};
            else if (cameraUri != null) files=new Uri[]{cameraUri};
        }
        completePicker(files);
    });

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        PushMessagingService.createChannels(this);
        uploads=OfflineUploads.get(this);
        tracking=LocationTracking.get(this);LocationTracking.createChannel(this);
        pendingNotificationId = getIntent().getStringExtra("notification_id");
        android.content.SharedPreferences auth=getPreferences(MODE_PRIVATE);
        if(auth.getLong("auth_expires",0)>System.currentTimeMillis()){authState=auth.getString("auth_state",null);authVerifier=auth.getString("auth_verifier",null);}
        root=new LinearLayout(this); root.setOrientation(LinearLayout.VERTICAL); setContentView(root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view,insets)->{
            androidx.core.graphics.Insets i=insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime());
            view.setPadding(i.left,i.top,i.right,i.bottom); return insets;
        });
        cameraHost=new FrameLayout(this);cameraHost.setBackgroundColor(android.graphics.Color.WHITE);root.addView(cameraHost,new LinearLayout.LayoutParams(-1,0,1));
        nativeCamera=new NativeCameraController(this,cameraHost);
        web=new WebView(this); web.setId(View.generateViewId());web.setBackgroundColor(android.graphics.Color.TRANSPARENT);cameraHost.addView(web,new FrameLayout.LayoutParams(-1,-1));
        WebSettings settings=web.getSettings(); settings.setJavaScriptEnabled(true); settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false); settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(true); settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUserAgentString(settings.getUserAgentString()+" FirstMateMobile/"+BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true); CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showError("Please update Android System WebView to use FirstMate."); return;
        }
        WebViewCompat.addWebMessageListener(web,"FirstMeasureNative",Set.of(BuildConfig.PORTAL_ORIGIN), (view,message,source,isMain,reply)->{
            if (!isMain || !policy.trusted(source.toString()) || !policy.trusted(view.getUrl())) return;
            handle(message.getData(),reply);
        });
        web.setWebViewClient(new WebViewClient(){
            @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon){loadFailed=false;nativeCameraSession="";nativeCamera.close();systemBars(false,false);}
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
                if(!request.isForMainFrame()) return !"https".equals(request.getUrl().getScheme());
                return navigate(request.getUrl().toString());
            }
            @Override public void onPageFinished(WebView view,String url){
                CookieManager.getInstance().flush(); deliverPendingNotification();
                // The error page finishes loading too; only a real page takes the native screen away.
                if(!loadFailed)hideOffline();
                if(policy.trusted(url)){offlineIo.execute(uploads::sessionChanged);offlineIo.execute(tracking::sessionChanged);}
            }
            @Override public void onReceivedError(WebView view,WebResourceRequest request,WebResourceError error){
                if(request.isForMainFrame()){loadFailed=true;showOffline(request.getUrl().toString(),R.string.offline_no_connection);}
            }
            @Override public void onReceivedHttpError(WebView view,WebResourceRequest request,WebResourceResponse response){
                if(request.isForMainFrame() && response.getStatusCode()>=500){loadFailed=true;showOffline(request.getUrl().toString(),R.string.offline_unavailable);}
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> callback,FileChooserParams params){
                if(!policy.trusted(view.getUrl())) { callback.onReceiveValue(null); return true; }
                completePicker(null); fileCallback=callback;
                String[] accepts=Arrays.stream(params.getAcceptTypes()).filter(s->s!=null&&!s.isBlank()).toArray(String[]::new);
                Intent files=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(accepts.length==1?accepts[0]:"*/*");
                if(accepts.length>1) files.putExtra(Intent.EXTRA_MIME_TYPES,accepts);
                files.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,params.getMode()==FileChooserParams.MODE_OPEN_MULTIPLE);
                boolean images=accepts.length==0 || Arrays.stream(accepts).anyMatch(s->s.startsWith("image/") || s.equals("*/*"));
                Intent camera=images?cameraIntent():null;
                try {
                    if(params.isCaptureEnabled() && camera!=null) picker.launch(camera);
                    else { Intent chooser=Intent.createChooser(files,"Choose files"); if(camera!=null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS,new Intent[]{camera}); picker.launch(chooser); }
                } catch(Exception e){ completePicker(null); showMessage("No compatible camera or file picker is available."); }
                return true;
            }
            @Override public boolean onCreateWindow(WebView view,boolean dialog,boolean gesture,android.os.Message message){
                if(!gesture)return false;
                WebView popup=new WebView(MainActivity.this);
                popup.setWebViewClient(new WebViewClient(){ @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){
                    String url=r.getUrl().toString(); if(policy.trusted(url))web.loadUrl(url);else external(url); v.destroy();return true;
                }});
                ((WebView.WebViewTransport)message.obj).setWebView(popup);message.sendToTarget();return true;
            }
            @Override public void onPermissionRequest(PermissionRequest request){
                if(!policy.trusted(request.getOrigin().toString()) || !policy.trusted(web.getUrl()) || audioRequest!=null || cameraRequest!=null){request.deny();return;}
                if(Arrays.equals(request.getResources(),new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE})){
                    cameraRequest=request;cameraPermission.launch(android.Manifest.permission.CAMERA);
                }else if(Arrays.equals(request.getResources(),new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE})){
                    audioRequest=request;microphone.launch(android.Manifest.permission.RECORD_AUDIO);
                }else request.deny();
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request){if(audioRequest==request)audioRequest=null;if(cameraRequest==request)cameraRequest=null;}
        });
        web.setDownloadListener((url,ua,disposition,mime,length)->{
            if(policy.trusted(url)) download(url,null,null); else showMessage("Open this download in your browser.");
        });
        getOnBackPressedDispatcher().addCallback(this,new OnBackPressedCallback(true){
            @Override public void handleOnBackPressed(){if(web.canGoBack())web.goBack();else finish();}
        });
        if(saved==null || web.restoreState(saved)==null) web.loadUrl(BuildConfig.PORTAL_ORIGIN+"/portal/");
        acceptAuthReturn(getIntent());
        pruneFiles();
        watchNetwork();
        offlineIo.execute(uploads::start);
        offlineIo.execute(tracking::appStarted);
    }
    /**
     * GP-270: a black status bar (top) and navigation bar (bottom), with light icons, while the page shows a black screen
     * that reaches that edge (the photo viewer, the camera); the app's own bars otherwise. With edge-to-edge (Android 15
     * and later) the bars are transparent over the root's padding (the insets listener), so the root paints those strips;
     * earlier versions colour the bars themselves.
     */
    @SuppressWarnings("deprecation")
    private void systemBars(boolean top,boolean bottom){
        if(root==null)return;
        Window window=getWindow();
        WindowInsetsControllerCompat bars=WindowCompat.getInsetsController(window,window.getDecorView());
        if(barStrips==null){
            if(!top&&!bottom)return;
            barsStatusColor=window.getStatusBarColor();barsNavigationColor=window.getNavigationBarColor();
            barsLightStatus=bars.isAppearanceLightStatusBars();barsLightNavigation=bars.isAppearanceLightNavigationBars();
            barStrips=new BarStrips(root);root.setBackground(barStrips);
        }
        barStrips.top=top;barStrips.bottom=bottom;barStrips.invalidateSelf();
        window.setStatusBarColor(top?android.graphics.Color.BLACK:barsStatusColor);
        window.setNavigationBarColor(bottom?android.graphics.Color.BLACK:barsNavigationColor);
        bars.setAppearanceLightStatusBars(!top&&barsLightStatus);
        bars.setAppearanceLightNavigationBars(!bottom&&barsLightNavigation);
    }
    /** The root's padding painted black: the top strip, and the bottom and side strips (where the navigation bar is). */
    private static final class BarStrips extends android.graphics.drawable.Drawable {
        private final android.graphics.Paint paint=new android.graphics.Paint();
        private final View view;
        boolean top,bottom;
        BarStrips(View view){this.view=view;paint.setColor(android.graphics.Color.BLACK);}
        @Override public void draw(android.graphics.Canvas canvas){
            android.graphics.Rect b=getBounds();
            if(top)canvas.drawRect(b.left,b.top,b.right,b.top+view.getPaddingTop(),paint);
            if(bottom){
                canvas.drawRect(b.left,b.bottom-view.getPaddingBottom(),b.right,b.bottom,paint);
                canvas.drawRect(b.left,b.top,b.left+view.getPaddingLeft(),b.bottom,paint);
                canvas.drawRect(b.right-view.getPaddingRight(),b.top,b.right,b.bottom,paint);
            }
        }
        @Override public void setAlpha(int alpha){}
        @Override public void setColorFilter(android.graphics.ColorFilter filter){}
        @Override public int getOpacity(){return android.graphics.PixelFormat.TRANSLUCENT;}
    }
    private boolean navigate(String url){ if(policy.trusted(url))return false;external(url);return true; }
    private void external(String url){
        if(!OriginPolicy.external(url))return;
        try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));}catch(Exception e){showMessage("No app is available to open this link.");}
    }
    private Intent cameraIntent(){
        if(androidx.core.content.ContextCompat.checkSelfPermission(this,android.Manifest.permission.CAMERA)!=android.content.pm.PackageManager.PERMISSION_GRANTED)return null;
        Intent intent=new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        if(intent.resolveActivity(getPackageManager())==null)return null;
        try {
            File file=File.createTempFile("photo-",".jpg",phoneDirectory());
            cameraUri=FileProvider.getUriForFile(this,BuildConfig.APPLICATION_ID+".files",file);
            intent.putExtra(MediaStore.EXTRA_OUTPUT,cameraUri).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setClipData(ClipData.newRawUri("photo",cameraUri)); return intent;
        } catch(IOException e){return null;}
    }
    private void completePicker(Uri[] files){ if(fileCallback!=null){fileCallback.onReceiveValue(files);fileCallback=null;} cameraUri=null; }
    private void handle(String raw,JavaScriptReplyProxy reply){
        String id="";
        try {
            if(raw==null||raw.length()>23*1024*1024)throw new Exception("Invalid request");
            JSONObject call=new JSONObject(raw);id=call.getString("id");
            if(id.length()>64||call.getInt("version")!=1)throw new Exception("Unsupported bridge version");
            JSONObject payload=call.optJSONObject("payload");if(payload==null)payload=new JSONObject();
            String method=call.getString("method");
            // A file chunk is 256 KB of data in base64; everything else but saveFile is small.
            if(raw.length()>(method.equals("saveFile")?23*1024*1024:method.equals("offlineUploads.put")?400*1024:32768))throw new Exception("Request too large");
            if(method.startsWith("camera")&&!method.equals("cameraOpen")&&!method.equals("cameraRead")&&!method.equals("cameraRelease")&&!method.equals("cameraDiagnostics")&&!payload.optString("session").equals(nativeCameraSession)){respond(reply,id,null,"camera_closed");return;}
            switch(call.getString("method")){
                case "cameraOpen": {
                    if(pendingNativeCamera!=null)throw new Exception("Camera permission pending");
                    String session=payload.getString("session");if(!session.matches("[a-fA-F0-9-]{36}"))throw new Exception("Invalid camera session");nativeCameraSession=session;
                    final JSONObject options=payload;final String requestId=id;
                    NativeCameraController.Reply done=(value,error)->respond(reply,requestId,value,error);
                    Runnable open=()->{try{if(!session.equals(nativeCameraSession)){done.complete(null,"camera_closed");return;}nativeCamera.bounds(options.getJSONObject("bounds"),web.getWidth());nativeCamera.open(options,done);}catch(Exception e){done.complete(null,"camera_unavailable");}};
                    if(androidx.core.content.ContextCompat.checkSelfPermission(this,android.Manifest.permission.CAMERA)==android.content.pm.PackageManager.PERMISSION_GRANTED)open.run();
                    else{pendingNativeCamera=open;pendingNativeReply=done;nativeCameraPermission.launch(android.Manifest.permission.CAMERA);}
                    break;
                }
                case "cameraDiagnostics":respond(reply,id,nativeCamera.diagnostics(),null);break;
                case "cameraBounds":nativeCamera.bounds(payload,web.getWidth());respond(reply,id,true,null);break;
                case "cameraZoom": {final String requestId=id;nativeCamera.zoom(payload.getDouble("value"),(value,error)->respond(reply,requestId,value,error));break;}
                case "cameraPhoto": {final String requestId=id;nativeCamera.photo((value,error)->respond(reply,requestId,value,error));break;}
                case "cameraRecord": {final String requestId=id;nativeCamera.record((value,error)->respond(reply,requestId,value,error));break;}
                case "cameraRecordStop":nativeCamera.stopRecording();respond(reply,id,true,null);break;
                case "cameraRecordPause":nativeCamera.pause(payload.optBoolean("paused"));respond(reply,id,true,null);break;
                case "cameraClose":nativeCameraSession="";nativeCamera.close();respond(reply,id,true,null);break;
                case "cameraRead":respond(reply,id,nativeCamera.read(payload.getString("token"),payload.getInt("offset")),null);break;
                case "cameraRelease":nativeCamera.release(payload.getString("token"));respond(reply,id,true,null);break;
                case "authenticate":
                    authVerifier=nonce();authState=nonce();
                    getPreferences(MODE_PRIVATE).edit().putString("auth_state",authState).putString("auth_verifier",authVerifier).putLong("auth_expires",System.currentTimeMillis()+600000).apply();
                    String challenge=android.util.Base64.encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(authVerifier.getBytes(java.nio.charset.StandardCharsets.UTF_8)),android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP|android.util.Base64.NO_PADDING);
                    startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(BuildConfig.PORTAL_ORIGIN+"/v1/mobile/auth/browser?challenge="+challenge+"&state="+authState)));respond(reply,id,true,null);break;
                case "info": {
                    List<String> capabilities=new ArrayList<>(List.of("files","camera","liveCamera","nativeCameraZoom","physicalCameraZoom","share","download","haptic","settings","push","offlineUploads","photoLibrarySave","offlineShell","systemBars","locationTracking"));
                    if(DEV_TOOLS){capabilities.add("shake");capabilities.add("screenshot");}
                    respond(reply,id,new JSONObject().put("bridgeVersion",1).put("platform","android").put("version",BuildConfig.VERSION_NAME).put("environment",BuildConfig.FLAVOR).put("capabilities",new org.json.JSONArray(capabilities)),null);break;
                }
                case "screenshot": if(!DEV_TOOLS){respond(reply,id,null,"unsupported");break;} screenshot(id,reply);break;
                case "pushStatus": respond(reply,id,new JSONObject().put("available",pushAvailable()).put("granted",pushPermissionGranted()),null);break;
                case "pushRegister":
                    if (!pushAvailable()) { respond(reply,id,null,"push_unavailable"); break; }
                    if (!pushPermissionGranted()) {
                        if (pushReply != null) { respond(reply,id,null,"push_in_progress"); break; }
                        pushReply=reply; pushRequestId=id; notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS);
                    } else requestPushToken(reply,id);
                    break;
                case "pushUnregister": respond(reply,id,true,null); break;
                case "systemBars":systemBars(payload.optBoolean("top"),payload.optBoolean("bottom"));respond(reply,id,true,null);break;
                case "haptic": web.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK);respond(reply,id,true,null);break;
                case "settings":startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName())));respond(reply,id,true,null);break;
                case "share":
                    String url=payload.optString("url");if(!url.isEmpty()&&!url.startsWith("https://"))throw new Exception("Unsupported share link");
                    String text=payload.optString("text")+(url.isEmpty()?"":"\n"+url);
                    startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,text).putExtra(Intent.EXTRA_SUBJECT,payload.optString("title")),"Share"));respond(reply,id,true,null);break;
                case "download":download(payload.getString("url"),id,reply);break;
                case "saveFile":
                    byte[] bytes=android.util.Base64.decode(payload.getString("data"),android.util.Base64.DEFAULT);
                    if(bytes.length>16*1024*1024)throw new Exception("File too large");
                    String name=payload.optString("name","download").replaceAll("[^a-zA-Z0-9._-]","_");if(name.length()>120)name=name.substring(name.length()-120);
                    File export=new File(phoneDirectory(),UUID.randomUUID()+"-"+name);
                    try(OutputStream output=new FileOutputStream(export)){output.write(bytes);}
                    Uri exported=FileProvider.getUriForFile(this,BuildConfig.APPLICATION_ID+".files",export);
                    startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType(payload.optString("mime","application/octet-stream")).putExtra(Intent.EXTRA_STREAM,exported).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),"Save or share"));respond(reply,id,true,null);break;
                case "offlineUploads.put": case "offlineUploads.status": case "offlineUploads.ack": case "offlineUploads.cancel":offline(method,payload,id,reply,false);break;
                case "offlineUploads.enqueue": {
                    final String requestId=id;final JSONObject job=payload;
                    // A camera-roll copy may need the storage permission first (Android 9 and older); the upload is queued either way.
                    if(job.optBoolean("saveToPhotos"))withPhotosPermission(()->offline("offlineUploads.enqueue",job,requestId,reply,true),()->offline("offlineUploads.enqueue",job,requestId,reply,false));
                    else offline("offlineUploads.enqueue",job,requestId,reply,false);
                    break;
                }
                case "photoLibrarySave": {
                    final String requestId=id;final JSONObject source=payload;
                    withPhotosPermission(()->offline("photoLibrarySave",source,requestId,reply,true),()->respond(reply,requestId,null,"photos_permission_denied"));
                    break;
                }
                case "locationTracking.status": case "locationTracking.start": case "locationTracking.stop":location(method,payload,id,reply);break;
                case "locationTracking.requestPermission":requestLocation(payload.optString("level","foreground"),id,reply);break;
                case "locationTracking.openSettings":respond(reply,id,locationSettings(payload.optString("target","app")),null);break;
                default:respond(reply,id,null,"unsupported");
            }
        }catch(Exception e){respond(reply,id,null,"invalid_request");}
    }
    private void offline(String method,JSONObject payload,String id,JavaScriptReplyProxy reply,boolean photosAllowed){
        offlineIo.execute(()->{
            Object result=null;String error=null;
            try{
                switch(method){
                    case "offlineUploads.put":result=uploads.store.put(payload.getString("id"),payload.optLong("offset",-1),java.util.Base64.getDecoder().decode(payload.optString("data")),payload.optBoolean("done"));break;
                    case "offlineUploads.enqueue":result=uploads.enqueue(payload,photosAllowed);break;
                    case "offlineUploads.status":result=uploads.store.status(ids(payload,false));break;
                    case "offlineUploads.ack":result=new JSONObject().put("acked",uploads.store.ack(ids(payload,true)));break;
                    case "offlineUploads.cancel":result=new JSONObject().put("cancelled",uploads.store.cancel(payload.getString("id")));break;
                    default:result=uploads.saveToPhotos(payload);
                }
            }catch(OfflineUploadRules.Rejected e){error=e.code;}
            catch(IllegalStateException|IOException e){error="storage_failed";}
            catch(Exception e){error="invalid_request";}
            final Object value=result;final String code=error;
            runOnUiThread(()->respond(reply,id,value,code));
        });
    }
    private void location(String method,JSONObject payload,String id,JavaScriptReplyProxy reply){
        offlineIo.execute(()->{
            Object result=null;String error=null;
            try{
                switch(method){
                    case "locationTracking.start":result=tracking.start(payload);break;
                    case "locationTracking.stop":result=tracking.stop(payload);break;
                    default:tracking.checkPermission();result=tracking.status();
                }
            }catch(OfflineUploadRules.Rejected e){error=e.code;}
            catch(IllegalStateException e){error="storage_failed";}
            catch(Exception e){error="invalid_request";}
            final Object value=result;final String code=error;
            runOnUiThread(()->respond(reply,id,value,code));
        });
    }
    /**
     * Location permission in two steps, each after an in-app disclosure (Google Play's "prominent disclosure"): while
     * using the app (with the notification permission on Android 13+), then "Allow all the time", which Android 11+
     * shows as its settings page. Answers the permission object; a refusal is not an error.
     */
    private void requestLocation(String level,String id,JavaScriptReplyProxy reply){
        if(!level.equals("foreground")&&!level.equals("background")){respond(reply,id,null,"invalid_request");return;}
        if(locationReply!=null){respond(reply,id,null,"permission_in_progress");return;}
        boolean background=level.equals("background");
        if(background&&!tracking.foregroundGranted()){respond(reply,id,null,"foreground_required");return;}
        boolean done=background?tracking.backgroundGranted():tracking.foregroundGranted()&&!"undetermined".equals(tracking.permission().optString("notifications"));
        if(done){offlineIo.execute(()->{tracking.checkPermission();tracking.ensureRunning();JSONObject p=tracking.permission();runOnUiThread(()->respond(reply,id,p,null));});return;}
        locationReply=reply;locationRequestId=id;locationLevel=level;
        String message=getString(R.string.location_disclosure_message)+(background?"\n\n"+getString(R.string.location_disclosure_background):"");
        new AlertDialog.Builder(this).setTitle(R.string.location_disclosure_title).setMessage(message).setCancelable(false)
            .setPositiveButton(R.string.location_disclosure_continue,(d,w)->{
                List<String> wanted=new ArrayList<>();
                if(background)wanted.add(android.Manifest.permission.ACCESS_BACKGROUND_LOCATION);
                else{wanted.add(android.Manifest.permission.ACCESS_FINE_LOCATION);wanted.add(android.Manifest.permission.ACCESS_COARSE_LOCATION);if(Build.VERSION.SDK_INT>=33)wanted.add(android.Manifest.permission.POST_NOTIFICATIONS);}
                try{locationPermission.launch(wanted.toArray(new String[0]));}catch(Exception e){locationAnswered();}
            })
            .setNegativeButton(R.string.location_disclosure_not_now,(d,w)->locationAnswered()).show();
    }
    private void locationAnswered(){
        JavaScriptReplyProxy reply=locationReply;String id=locationRequestId,level=locationLevel;
        locationReply=null;locationRequestId=null;locationLevel=null;
        if(reply==null)return;
        offlineIo.execute(()->{
            if("background".equals(level))tracking.asked("background");else{tracking.asked("foreground");if(Build.VERSION.SDK_INT>=33)tracking.asked("notifications");}
            tracking.checkPermission();tracking.ensureRunning();
            JSONObject p=tracking.permission();runOnUiThread(()->respond(reply,id,p,null));
        });
    }
    /** `locationTracking.openSettings { target }`: the app's settings, the battery optimization list or location services. */
    private boolean locationSettings(String target){
        Intent intent;
        switch(target){
            case "battery":intent=new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);break;
            case "location":intent=new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);break;
            default:intent=new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName()));
        }
        try{startActivity(intent);return true;}
        catch(Exception e){try{startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName())));return true;}catch(Exception ignored){return false;}}
    }
    private static List<String> ids(JSONObject payload,boolean required) throws Exception {
        org.json.JSONArray list=payload.optJSONArray("ids");
        if(list==null){if(required||(payload.has("ids")&&!payload.isNull("ids")))throw new OfflineUploadRules.Rejected("invalid_request");return null;}
        if(list.length()>500)throw new OfflineUploadRules.Rejected("invalid_request");
        List<String> out=new ArrayList<>();for(int i=0;i<list.length();i++)out.add(OfflineUploadRules.id(list.opt(i)));return out;
    }
    private void withPhotosPermission(Runnable granted,Runnable denied){
        if(Build.VERSION.SDK_INT>=29||androidx.core.content.ContextCompat.checkSelfPermission(this,android.Manifest.permission.WRITE_EXTERNAL_STORAGE)==android.content.pm.PackageManager.PERMISSION_GRANTED){granted.run();return;}
        if(photosGranted!=null||photosDenied!=null){denied.run();return;}
        photosGranted=granted;photosDenied=denied;photosPermission.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE);
    }
    /** Takes the place of the browser error page. Nothing the WebView stored is touched. */
    private void showOffline(String url,int message){
        if(isFinishing()||cameraHost==null)return;
        failedUrl=url;
        if(offlineScreen==null){
            LinearLayout box=new LinearLayout(this);box.setOrientation(LinearLayout.VERTICAL);box.setGravity(Gravity.CENTER);box.setBackgroundColor(android.graphics.Color.WHITE);box.setClickable(true);box.setFocusable(true);
            int space=(int)(32*getResources().getDisplayMetrics().density);box.setPadding(space,space,space,space);
            offlineMessage=new TextView(this);offlineMessage.setGravity(Gravity.CENTER);offlineMessage.setTextSize(17);offlineMessage.setTextColor(0xFF1F2933);
            Button retry=new Button(this);retry.setText(R.string.offline_retry);retry.setOnClickListener(view->retryLoad());
            LinearLayout.LayoutParams below=new LinearLayout.LayoutParams(-2,-2);below.topMargin=space/2;
            box.addView(offlineMessage,new LinearLayout.LayoutParams(-1,-2));box.addView(retry,below);
            cameraHost.addView(box,new FrameLayout.LayoutParams(-1,-1));offlineScreen=box;
        }
        offlineMessage.setText(message);offlineScreen.setVisibility(View.VISIBLE);offlineScreen.bringToFront();
    }
    private void hideOffline(){if(offlineScreen!=null)offlineScreen.setVisibility(View.GONE);}
    private boolean offlineShown(){return offlineScreen!=null&&offlineScreen.getVisibility()==View.VISIBLE;}
    private void retryLoad(){
        // Only a portal page is loaded again as it was; a failed sign-in exchange or download starts from the portal.
        boolean portal=false;
        try{String path=failedUrl==null?null:Uri.parse(failedUrl).getPath();portal=path!=null&&path.startsWith("/portal/")&&policy.trusted(failedUrl);}catch(Exception ignored){}
        web.loadUrl(portal?failedUrl:BuildConfig.PORTAL_ORIGIN+"/portal/");
    }
    /** Loads again by itself when a connection returns while the native screen is up. */
    private void watchNetwork(){
        try{
            ConnectivityManager manager=getSystemService(ConnectivityManager.class);
            networkCallback=new ConnectivityManager.NetworkCallback(){
                @Override public void onAvailable(Network network){runOnUiThread(()->networkReturned());}
                @Override public void onLost(Network network){networkValidated=false;}
                @Override public void onCapabilitiesChanged(Network network,NetworkCapabilities capabilities){
                    boolean validated=capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),returned=validated&&!networkValidated;
                    networkValidated=validated;if(returned)runOnUiThread(()->networkReturned());
                }
            };
            manager.registerDefaultNetworkCallback(networkCallback);
        }catch(Exception e){networkCallback=null;}
    }
    private void networkReturned(){
        if(isFinishing()||web==null||!offlineShown()||System.currentTimeMillis()-lastAutomaticRetry<3000)return;
        lastAutomaticRetry=System.currentTimeMillis();retryLoad();
    }
    private void respond(JavaScriptReplyProxy reply,String id,Object value,String error){
        if(reply==null)return;
        try{JSONObject result=new JSONObject().put("id",id);if(error!=null)result.put("error",new JSONObject().put("code",error).put("message","The phone action could not be completed."));else result.put("result",value);reply.postMessage(result.toString());}catch(Exception ignored){}
    }
    private boolean pushAvailable(){ return !FirebaseApp.getApps(this).isEmpty(); }
    private boolean pushPermissionGranted(){
        return NotificationManagerCompat.from(this).areNotificationsEnabled()
            && (Build.VERSION.SDK_INT < 33 || androidx.core.content.ContextCompat.checkSelfPermission(this,android.Manifest.permission.POST_NOTIFICATIONS)==android.content.pm.PackageManager.PERMISSION_GRANTED);
    }
    private void requestPushToken(JavaScriptReplyProxy reply,String id){
        if (!pushPermissionGranted()) { respond(reply,id,new JSONObject(),null); return; }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult()==null) { respond(reply,id,null,"push_registration_failed"); return; }
            try { respond(reply,id,new JSONObject().put("token",task.getResult()).put("platform","android").put("environment",BuildConfig.FLAVOR),null); }
            catch(Exception e){respond(reply,id,null,"push_registration_failed");}
        });
    }
    private void deliverPendingNotification(){
        if (pendingNotificationId==null || !policy.trusted(web.getUrl())) return;
        String id=pendingNotificationId;pendingNotificationId=null;
        try { web.evaluateJavascript("window.dispatchEvent(new CustomEvent('fm:native:push',{detail:"+new JSONObject().put("notification_id",id).toString()+"}))",null); }
        catch(Exception ignored){}
    }
    private void download(String url,String id,JavaScriptReplyProxy reply){
        if(!policy.trusted(url)){respond(reply,id,null,"untrusted_url");return;}
        if(!inflight.add(url)){respond(reply,id,null,"download_in_progress");return;}
        String cookies=CookieManager.getInstance().getCookie(url);
        io.execute(()->{
            File file=null;
            try {
                URL current=new URL(url);HttpURLConnection connection=null;
                for(int redirects=0;redirects<6;redirects++){
                    if(!policy.trusted(current.toString()))throw new IOException("Untrusted redirect");
                    connection=(HttpURLConnection)current.openConnection();connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(15000);connection.setReadTimeout(30000);
                    if(cookies!=null)connection.setRequestProperty("Cookie",cookies);
                    int code=connection.getResponseCode();
                    if(code>=300&&code<400){String location=connection.getHeaderField("Location");connection.disconnect();if(location==null)throw new IOException("Missing location");current=new URL(current,location);continue;}
                    if(code!=200)throw new IOException("Download unavailable");break;
                }
                if(connection==null||connection.getResponseCode()!=200)throw new IOException("Too many redirects");
                String mime=connection.getContentType();if(mime==null||mime.startsWith("text/html"))throw new IOException("Please sign in again");
                String name=URLUtil.guessFileName(current.toString(),connection.getHeaderField("Content-Disposition"),mime).replaceAll("[^a-zA-Z0-9._-]","_");
                file=new File(phoneDirectory(),UUID.randomUUID()+"-"+name);
                try(InputStream input=connection.getInputStream();OutputStream output=new FileOutputStream(file)){
                    byte[] buffer=new byte[65536];long size=0;int count;
                    while((count=input.read(buffer))!=-1){size+=count;if(size>150L*1024*1024)throw new IOException("Download too large");output.write(buffer,0,count);}
                }finally{connection.disconnect();}
                File completed=file;String type=mime.split(";")[0];
                runOnUiThread(()->{inflight.remove(url);if(isFinishing())return;Uri uri=FileProvider.getUriForFile(this,BuildConfig.APPLICATION_ID+".files",completed);
                    startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM,uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),"Save or share"));respond(reply,id,true,null);});
            }catch(Exception e){if(file!=null)file.delete();runOnUiThread(()->{inflight.remove(url);respond(reply,id,null,"download_failed");showMessage("Download failed. Check your connection and sign-in, then try again.");});}
        });
    }
    private File phoneDirectory(){File directory=new File(getCacheDir(),"phone");directory.mkdirs();return directory;}
    private String nonce(){byte[] bytes=new byte[32];new java.security.SecureRandom().nextBytes(bytes);return android.util.Base64.encodeToString(bytes,android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP|android.util.Base64.NO_PADDING);}
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);setIntent(intent);acceptAuthReturn(intent);
        String notificationId=intent.getStringExtra("notification_id");
        if(notificationId!=null){pendingNotificationId=notificationId;deliverPendingNotification();}
    }
    private void acceptAuthReturn(Intent intent){
        Uri url=intent.getData();
        if(url==null||!BuildConfig.APPLICATION_ID.equals(url.getScheme())||!"auth".equals(url.getHost())||authState==null||!authState.equals(url.getQueryParameter("state")))return;
        String code=url.getQueryParameter("code");if(code==null||!code.matches("[A-Za-z0-9_-]{43}"))return;
        String body="code="+code+"&verifier="+authVerifier;authState=null;authVerifier=null;
        getPreferences(MODE_PRIVATE).edit().remove("auth_state").remove("auth_verifier").remove("auth_expires").apply();
        web.postUrl(BuildConfig.PORTAL_ORIGIN+"/v1/mobile/auth/exchange",body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }
    private void pruneFiles(){File[] files=phoneDirectory().listFiles();if(files!=null)for(File file:files)if(file.lastModified()<System.currentTimeMillis()-86400000L)file.delete();}
    private void showError(String message){
        if(isFinishing())return;
        new AlertDialog.Builder(this).setTitle("FirstMate").setMessage(message).setPositiveButton("Try again",(d,w)->web.loadUrl(BuildConfig.PORTAL_ORIGIN+"/portal/")).setNegativeButton("Close",(d,w)->finish()).show();
    }
    private void showMessage(String message){if(!isFinishing())Toast.makeText(this,message,Toast.LENGTH_LONG).show();}
    @Override protected void onSaveInstanceState(Bundle out){super.onSaveInstanceState(out);web.saveState(out);}
    @Override protected void onPause(){super.onPause();stopShake();if(nativeCamera!=null)nativeCamera.stopRecording();if(web!=null)web.onPause();CookieManager.getInstance().flush();}
    @Override protected void onResume(){super.onResume();if(web!=null)web.onResume();if(uploads!=null)offlineIo.execute(uploads::sessionChanged);if(tracking!=null)offlineIo.execute(tracking::sessionChanged);startShake();}

    /** Development builds: listen for a shake while the app is in front and tell the page (fm:native:shake). */
    private void startShake(){
        if(!DEV_TOOLS||shakeListener!=null)return;
        sensors=getSystemService(SensorManager.class);if(sensors==null)return;
        Sensor linear=sensors.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION),raw=linear==null?sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER):null;
        Sensor sensor=linear!=null?linear:raw;if(sensor==null)return;
        boolean withGravity=linear==null;
        ShakeDetector detector=new ShakeDetector(this::shaken);
        shakeListener=new SensorEventListener(){
            @Override public void onSensorChanged(SensorEvent e){detector.sample(e.values[0],e.values[1],e.values[2],e.timestamp/1_000_000L,withGravity);}
            @Override public void onAccuracyChanged(Sensor s,int accuracy){}
        };
        sensors.registerListener(shakeListener,sensor,SensorManager.SENSOR_DELAY_GAME);
    }
    private void stopShake(){if(sensors!=null&&shakeListener!=null)sensors.unregisterListener(shakeListener);shakeListener=null;}
    private void shaken(){
        runOnUiThread(()->{
            if(web==null||isFinishing()||offlineShown()||!policy.trusted(web.getUrl()))return;
            web.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('fm:native:shake'))",null);
        });
    }
    /** Development builds: the web view as it is on screen (GPU layers included), as a JPEG of at most 1600 px. */
    private void screenshot(String id,JavaScriptReplyProxy reply){
        if(web==null||web.getWidth()==0||web.getHeight()==0){respond(reply,id,null,"screenshot_failed");return;}
        int[] at=new int[2];web.getLocationInWindow(at);
        Bitmap shot=Bitmap.createBitmap(web.getWidth(),web.getHeight(),Bitmap.Config.ARGB_8888);
        PixelCopy.request(getWindow(),new android.graphics.Rect(at[0],at[1],at[0]+web.getWidth(),at[1]+web.getHeight()),shot,result->{
            if(result!=PixelCopy.SUCCESS){shot.recycle();respond(reply,id,null,"screenshot_failed");return;}
            io.execute(()->{
                try{
                    double scale=Math.min(1,1600.0/Math.max(shot.getWidth(),shot.getHeight()));
                    Bitmap out=scale<1?Bitmap.createScaledBitmap(shot,(int)Math.round(shot.getWidth()*scale),(int)Math.round(shot.getHeight()*scale),true):shot;
                    ByteArrayOutputStream jpeg=new ByteArrayOutputStream();out.compress(Bitmap.CompressFormat.JPEG,85,jpeg);
                    JSONObject value=new JSONObject().put("mime","image/jpeg").put("width",out.getWidth()).put("height",out.getHeight()).put("data",android.util.Base64.encodeToString(jpeg.toByteArray(),android.util.Base64.NO_WRAP));
                    if(out!=shot)out.recycle();shot.recycle();
                    runOnUiThread(()->respond(reply,id,value,null));
                }catch(Exception e){runOnUiThread(()->respond(reply,id,null,"screenshot_failed"));}
            });
        },new Handler(Looper.getMainLooper()));
    }
    @Override protected void onDestroy(){
        completePicker(null);if(nativeCamera!=null)nativeCamera.destroy();if(web!=null){web.stopLoading();web.destroy();}io.shutdownNow();
        if(networkCallback!=null)try{getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback);}catch(Exception ignored){}
        // Queued file writes finish; the uploads themselves belong to WorkManager, not to this activity.
        offlineIo.shutdown();super.onDestroy();
    }
}
