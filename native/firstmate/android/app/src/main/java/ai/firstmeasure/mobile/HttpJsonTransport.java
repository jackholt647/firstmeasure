package ai.firstmeasure.mobile;

import ai.firstmeasure.mobile.OfflineUploadRunner.Response;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;

/** One JSON POST. A redirect is answered to the caller and never followed; at most 256 KB of the answer is kept. */
final class HttpJsonTransport implements LocationUploadRunner.Transport {
    @Override public Response post(String url, Map<String, String> headers, byte[] body) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(60000);
            connection.setUseCaches(false);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            for (Map.Entry<String, String> header : headers.entrySet()) if (header.getValue() != null) connection.setRequestProperty(header.getKey(), header.getValue());
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            int status = connection.getResponseCode();
            InputStream answer = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            ByteArrayOutputStream kept = new ByteArrayOutputStream();
            boolean truncated = false;
            if (answer != null) try (InputStream in = answer) {
                byte[] buffer = new byte[16384];
                for (int count; (count = in.read(buffer)) != -1;) {
                    int room = OfflineUploadRules.MAX_BODY_BYTES - kept.size();
                    if (count > room) { kept.write(buffer, 0, room); truncated = true; break; }
                    kept.write(buffer, 0, count);
                }
            }
            return new Response(status, kept.toByteArray(), truncated);
        } finally { connection.disconnect(); }
    }
}
