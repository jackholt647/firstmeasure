import UIKit
import WebKit
import AuthenticationServices
import CryptoKit
import Security
import UserNotifications
import Network

final class PortalController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate, ASWebAuthenticationPresentationContextProviding {
    private let policy = OriginPolicy(Bundle.main.object(forInfoDictionaryKey: "PortalOrigin") as? String ?? "https://dev.1m8.ai")
    private var web: WKWebView!
    private var downloads: [ObjectIdentifier: (URL, String?, String)] = [:]
    private let progress = UIProgressView(progressViewStyle: .bar)
    private var observation: NSKeyValueObservation?
    private var downloadIDs: [String: String] = [:]
    private var authentication: ASWebAuthenticationSession?
    private var pendingNotificationId: String?
    private let offlineScreen = OfflineScreen()
    private let pathMonitor = NWPathMonitor()
    private var failedURL: URL?
    private var lastAutomaticRetry = Date.distantPast
    // Development tools (README "Development tools"): a shake opens the portal's dev tray and the page can capture the
    // web view for an issue. Development builds only; production neither reports nor answers them.
    private let devTools = (Bundle.main.object(forInfoDictionaryKey: "AppEnvironment") as? String ?? "development") == "development"
    /// GP-270: the strips above and below the web view (status bar, home indicator) are the controller's own. While the
    /// page shows a black screen that reaches an edge (the photo viewer, the camera), that strip is black, and the status
    /// bar's text light.
    private let topBar = UIView(), bottomBar = UIView()
    override var preferredStatusBarStyle: UIStatusBarStyle { topBar.isHidden ? .default : .lightContent }
    private func systemBars(top: Bool, bottom: Bool) {
        bottomBar.isHidden = !bottom
        guard topBar.isHidden == top else { return }
        topBar.isHidden = !top
        setNeedsStatusBarAppearanceUpdate()
    }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { view.window! }
    private func nonce() -> String { var bytes = [UInt8](repeating: 0, count: 32); precondition(SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess); return encoded(Data(bytes)) }
    private func encoded(_ data: Data) -> String { data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        // App-Bound Domains (WKAppBoundDomains in Info.plist). WebKit runs a service worker in the web view of an app
        // only for those domains and only in a web view limited to them; the offline code of the portal is a service
        // worker. With the key present, this is also what keeps the bridge (script messages, evaluateJavaScript)
        // and the cookie store working. Top-level navigation was already limited to the portal origin.
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.userContentController.add(WeakMessageHandler(self), name: "firstmeasure")
        // The bridge is installed globally by WebKit, but every call validates its actual frame origin.
        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self; web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.customUserAgent = nil
        web.translatesAutoresizingMaskIntoConstraints = false
        web.accessibilityIdentifier = "firstmeasure.portal"
        progress.translatesAutoresizingMaskIntoConstraints = false
        offlineScreen.translatesAutoresizingMaskIntoConstraints = false
        offlineScreen.onRetry = { [weak self] in self?.retryLoad() }
        view.addSubview(web); view.addSubview(progress); view.addSubview(offlineScreen)
        for bar in [topBar, bottomBar] { bar.backgroundColor = .black; bar.isHidden = true; bar.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(bar) }
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progress.topAnchor.constraint(equalTo: web.topAnchor), progress.leadingAnchor.constraint(equalTo: view.leadingAnchor), progress.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            offlineScreen.topAnchor.constraint(equalTo: web.topAnchor), offlineScreen.bottomAnchor.constraint(equalTo: web.bottomAnchor),
            offlineScreen.leadingAnchor.constraint(equalTo: web.leadingAnchor), offlineScreen.trailingAnchor.constraint(equalTo: web.trailingAnchor),
            topBar.topAnchor.constraint(equalTo: view.topAnchor), topBar.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            topBar.leadingAnchor.constraint(equalTo: view.leadingAnchor), topBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bottomBar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor), bottomBar.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            bottomBar.leadingAnchor.constraint(equalTo: view.leadingAnchor), bottomBar.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        observation = web.observe(\.estimatedProgress, options: [.new]) { [weak self] web, _ in
            self?.progress.progress = Float(web.estimatedProgress); self?.progress.isHidden = web.estimatedProgress >= 1
        }
        let cache = phoneDirectory()
        if let files = try? FileManager.default.contentsOfDirectory(at: cache, includingPropertiesForKeys: [.contentModificationDateKey]) {
            for file in files where ((try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)?.timeIntervalSinceNow ?? 0) < -86400 { try? FileManager.default.removeItem(at: file) }
        }
        loadPortal()
        // The system shake gesture would otherwise offer Undo in a text field; in development a shake is the dev tray.
        if devTools { UIApplication.shared.applicationSupportsShakeToEdit = false }
        // Load again by itself when a connection returns while the native screen is up.
        pathMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            DispatchQueue.main.async { self?.networkReturned() }
        }
        pathMonitor.start(queue: DispatchQueue(label: "ai.firstmeasure.mobile.network"))
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            OfflineUploader.shared.sessionChanged()
            LocationTracker.shared.sessionChanged()
        }
    }
    override var canBecomeFirstResponder: Bool { devTools }
    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); if devTools { becomeFirstResponder() } }
    /** Development builds: the system shake gesture (the responder chain brings it here from the web view) opens the dev tray. */
    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        guard devTools, motion == .motionShake, offlineScreen.isHidden, policy.trusted(web.url) else { super.motionEnded(motion, with: event); return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('fm:native:shake'))", completionHandler: nil)
    }
    /** Development builds: the web view as it is on screen, as a JPEG of at most 1600 px. */
    private func screenshot(_ id: String) {
        let configuration = WKSnapshotConfiguration()
        configuration.afterScreenUpdates = true
        web.takeSnapshot(with: configuration) { [weak self] image, _ in
            guard let self, let image else { self?.reply(id, error: "screenshot_failed"); return }
            let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
            let scale = min(1, 1600 / max(pixels.width, pixels.height))
            let size = CGSize(width: (pixels.width * scale).rounded(), height: (pixels.height * scale).rounded())
            let format = UIGraphicsImageRendererFormat(); format.scale = 1
            let jpeg = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            self.reply(id, result: ["mime": "image/jpeg", "width": Int(size.width), "height": Int(size.height), "data": jpeg.base64EncodedString()])
        }
    }
    private func loadPortal() { web.load(URLRequest(url: policy.origin.appendingPathComponent("portal/"))) }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        deliverPendingNotification()
        // Someone may have signed in: uploads that waited for a session go again.
        OfflineUploader.shared.sessionChanged()
        LocationTracker.shared.sessionChanged()
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { offlineScreen.isHidden = true; systemBars(top: false, bottom: false) }
    func openNotification(_ id: String) { pendingNotificationId = id; deliverPendingNotification() }
    private func deliverPendingNotification() {
        guard let id = pendingNotificationId, let web, policy.trusted(web.url),
              let data = try? JSONSerialization.data(withJSONObject: ["notification_id": id]),
              let json = String(data: data, encoding: .utf8) else { return }
        pendingNotificationId = nil
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('fm:native:push',{detail:\(json)}))", completionHandler: nil)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.targetFrame?.isMainFrame == false { decisionHandler(url.scheme == "https" ? .allow : .cancel); return }
        if policy.trusted(url) {
            if action.shouldPerformDownload { decisionHandler(.download) }
            else if action.targetFrame == nil { web.load(action.request); decisionHandler(.cancel) }
            else { decisionHandler(.allow) }
        } else {
            if action.targetFrame?.isMainFrame != false && policy.external(url) { UIApplication.shared.open(url) }
            decisionHandler(.cancel)
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if !response.isForMainFrame { decisionHandler(response.response.url?.scheme == "https" ? .allow : .cancel); return }
        guard policy.trusted(response.response.url) else { decisionHandler(.cancel); return }
        if !response.canShowMIMEType || (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().contains("attachment") == true {
            decisionHandler(.download)
        } else { decisionHandler(.allow) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { loadFailed(error) }
    /// The page could not be fetched at all (no connection, server unreachable): the native screen takes the place
    /// of a blank web view. Other failures (a download taking over, a refused navigation) leave the page as it is.
    /// Nothing the web view stored is touched.
    private func loadFailed(_ error: Error) {
        let failure = error as NSError
        guard failure.domain == NSURLErrorDomain, failure.code != NSURLErrorCancelled else { return }
        failedURL = failure.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        offlineScreen.isHidden = false
        view.bringSubviewToFront(offlineScreen)
    }
    private func retryLoad() {
        // Only a portal page is loaded again as it was; a failed sign-in exchange starts from the portal.
        if let url = failedURL, policy.trusted(url), url.path.hasPrefix("/portal/") { web.load(URLRequest(url: url)) } else { loadPortal() }
    }
    private func networkReturned() {
        guard isViewLoaded, !offlineScreen.isHidden, Date().timeIntervalSince(lastAutomaticRetry) > 3 else { return }
        lastAutomaticRetry = Date()
        retryLoad()
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { connectionError(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    private func connectionError(_ error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        let alert = UIAlertController(title: "FirstMate", message: "Unable to connect. Check your connection and try again.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Try again", style: .default) { [weak self] _ in self?.loadPortal() })
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        if presentedViewController == nil { present(alert, animated: true) }
    }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(frame.isMainFrame && trusted(origin) ? .prompt : .deny)
    }
    private func trusted(_ origin: WKSecurityOrigin) -> Bool { origin.protocol == "https" && origin.host.lowercased() == policy.origin.host?.lowercased() && (origin.port == 0 || origin.port == 443) }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, trusted(message.frameInfo.securityOrigin), policy.trusted(web.url),
              let raw = message.body as? String, raw.utf8.count <= 23 * 1024 * 1024,
              let data = raw.data(using: .utf8), let call = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = call["id"] as? String, id.count <= 64 else { return }
        guard call["version"] as? Int == 1 else { reply(id, error: "unsupported_version"); return }
        let payload = call["payload"] as? [String: Any] ?? [:]
        let method = call["method"] as? String
        // A file chunk is 256 KB of data in base64; everything else but saveFile is small.
        guard raw.utf8.count <= 32768 || method == "saveFile" || (method == "offlineUploads.put" && raw.utf8.count <= 400 * 1024) else { reply(id, error: "request_too_large"); return }
        switch method {
        case "authenticate":
            let verifier = nonce(), state = nonce(), challenge = encoded(Data(SHA256.hash(data: Data(verifier.utf8))))
            let scheme = Bundle.main.bundleIdentifier!
            let url = URL(string: policy.origin.absoluteString + "/v1/mobile/auth/browser?challenge=\(challenge)&state=\(state)")!
            authentication = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callback, error in
                DispatchQueue.main.async {
                    guard let self else { return }; self.authentication = nil
                    guard error == nil, let callback, let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
                          callback.scheme == scheme, callback.host == "auth", items.first(where: { $0.name == "state" })?.value == state,
                          let code = items.first(where: { $0.name == "code" })?.value, code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else { return }
                    var request = URLRequest(url: self.policy.origin.appendingPathComponent("v1/mobile/auth/exchange")); request.httpMethod = "POST"
                    request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type"); request.httpBody = Data("code=\(code)&verifier=\(verifier)".utf8)
                    self.web.load(request)
                }
            }
            authentication?.presentationContextProvider = self
            if authentication?.start() == true { reply(id, result: true) } else { reply(id, error: "authentication_unavailable") }
        case "info":
            var capabilities = ["files", "camera", "liveCamera", "share", "download", "haptic", "settings", "push", "offlineUploads", "photoLibrarySave", "offlineShell", "systemBars", "locationTracking"]
            if devTools { capabilities += ["shake", "screenshot"] }
            reply(id, result: ["bridgeVersion": 1, "platform": "ios", "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0", "environment": Bundle.main.object(forInfoDictionaryKey: "AppEnvironment") as? String ?? "development", "capabilities": capabilities])
        case "screenshot":
            if devTools { screenshot(id) } else { reply(id, error: "unsupported") }
        case "pushStatus":
            UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
                DispatchQueue.main.async { self?.reply(id, result: ["available": true, "granted": settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional]) }
            }
        case "pushRegister":
            (UIApplication.shared.delegate as? AppDelegate)?.registerPush { [weak self] token in
                guard let self else { return }
                if let token { self.reply(id, result: ["token": token, "platform": "ios", "environment": Bundle.main.object(forInfoDictionaryKey: "AppEnvironment") as? String ?? "development"]) }
                else { self.reply(id, result: ["granted": false]) }
            }
        case "pushUnregister": reply(id, result: true)
        case "systemBars": systemBars(top: payload["top"] as? Bool ?? false, bottom: payload["bottom"] as? Bool ?? false); reply(id, result: true)
        case "haptic": UIImpactFeedbackGenerator(style: .light).impactOccurred(); reply(id, result: true)
        case "settings": if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }; reply(id, result: true)
        case "share":
            var items: [Any] = []
            if let text = payload["text"] as? String, !text.isEmpty { items.append(text) }
            if let value = payload["url"] as? String, !value.isEmpty {
                guard let url = URL(string: value), url.scheme == "https", url.host != nil else { reply(id, error: "invalid_url"); return }
                items.append(url)
            }
            guard !items.isEmpty else { reply(id, error: "empty_share"); return }
            share(items); reply(id, result: true)
        case "download":
            guard let rawURL = payload["url"] as? String, let url = URL(string: rawURL), policy.trusted(url) else { reply(id, error: "untrusted_url"); return }
            guard downloadIDs[rawURL] == nil else { reply(id, error: "download_in_progress"); return }
            downloadIDs[rawURL] = id
            web.startDownload(using: URLRequest(url: url)) { [weak self] download in download.delegate = self }
        case "saveFile":
            guard let encoded = payload["data"] as? String, let bytes = Data(base64Encoded: encoded), bytes.count <= 16 * 1024 * 1024 else { reply(id, error: "invalid_file"); return }
            let name = URL(fileURLWithPath: payload["name"] as? String ?? "download").lastPathComponent
            let file = phoneDirectory().appendingPathComponent(UUID().uuidString + "-" + String(name.suffix(120)))
            do { try bytes.write(to: file, options: .atomic); share([file]); reply(id, result: true) } catch { reply(id, error: "save_failed") }
        case "offlineUploads.put", "offlineUploads.enqueue", "offlineUploads.status", "offlineUploads.ack", "offlineUploads.cancel", "photoLibrarySave":
            OfflineUploader.shared.perform(method ?? "", payload: payload) { [weak self] result, error in
                if let error { self?.reply(id, error: error) } else { self?.reply(id, result: result ?? NSNull()) }
            }
        case "locationTracking.status", "locationTracking.start", "locationTracking.stop", "locationTracking.requestPermission", "locationTracking.openSettings":
            LocationTracker.shared.perform(method ?? "", payload: payload) { [weak self] result, error in
                DispatchQueue.main.async { if let error { self?.reply(id, error: error) } else { self?.reply(id, result: result ?? NSNull()) } }
            }
        default: reply(id, error: "unsupported")
        }
    }
    private func reply(_ id: String, result: Any = NSNull(), error: String? = nil) {
        var value: [String: Any] = ["id": id, "result": result]
        if let error { value["error"] = ["code": error, "message": "The phone action could not be completed."] }
        guard let data = try? JSONSerialization.data(withJSONObject: value), let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('fm:native:reply',{detail:\(json)}))", completionHandler: nil)
    }
    private func share(_ items: [Any]) {
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        if presentedViewController == nil { present(sheet, animated: true) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard frame.isMainFrame, trusted(frame.securityOrigin), presentedViewController == nil else { completionHandler(); return }
        let alert = UIAlertController(title: "FirstMate", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() }); present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard frame.isMainFrame, trusted(frame.securityOrigin), presentedViewController == nil else { completionHandler(false); return }
        let alert = UIAlertController(title: "FirstMate", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) }); present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard frame.isMainFrame, trusted(frame.securityOrigin), presentedViewController == nil else { completionHandler(nil); return }
        let alert = UIAlertController(title: "FirstMate", message: prompt, preferredStyle: .alert); alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) }); present(alert, animated: true)
    }
    private func phoneDirectory() -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("FirstMeasure", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        guard policy.trusted(response.url), response.mimeType != "text/html", response.expectedContentLength <= 150 * 1024 * 1024,
              (response as? HTTPURLResponse)?.statusCode == 200 else { completionHandler(nil); return }
        let original = download.originalRequest?.url?.absoluteString ?? ""
        let file = phoneDirectory().appendingPathComponent(UUID().uuidString + "-" + URL(fileURLWithPath: suggestedFilename).lastPathComponent)
        downloads[ObjectIdentifier(download)] = (file, downloadIDs[original], original)
        completionHandler(file)
    }
    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) { decisionHandler(policy.trusted(request.url) ? .allow : .cancel) }
    func downloadDidFinish(_ download: WKDownload) {
        guard let (file, id, original) = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        downloadIDs.removeValue(forKey: original)
        share([file]); if let id { reply(id, result: true) }
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let entry = downloads.removeValue(forKey: ObjectIdentifier(download))
        let original = entry?.2 ?? download.originalRequest?.url?.absoluteString ?? ""
        let id = downloadIDs.removeValue(forKey: original)
        if let file = entry?.0 { try? FileManager.default.removeItem(at: file) }
        if let id { reply(id, error: "download_failed") }
        connectionError(error)
    }
}

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?
    init(_ delegate: WKScriptMessageHandler) { self.delegate = delegate }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) { delegate?.userContentController(userContentController, didReceive: message) }
}
