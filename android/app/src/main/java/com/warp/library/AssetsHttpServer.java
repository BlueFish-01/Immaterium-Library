package com.warp.library;

import android.content.res.AssetManager;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 把 APK 里的 assets 用本地 HTTP 提供出来。
 *
 * 为什么不用 file://：Android WebView 从 Chrome 87 起，file:// 页面的
 * fetch/XHR 被严格限制，连不到局域网里的电脑。改成 http://127.0.0.1
 * 就没有这个问题。
 */
public class AssetsHttpServer {

    private final AssetManager assets;
    private final int port;
    private ServerSocket server;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    public AssetsHttpServer(AssetManager assets, int port) {
        this.assets = assets;
        this.port = port;
    }

    public void start() throws IOException {
        server = new ServerSocket();
        server.bind(new InetSocketAddress("127.0.0.1", port));
        Thread t = new Thread(() -> {
            while (!server.isClosed()) {
                try {
                    Socket s = server.accept();
                    pool.submit(() -> handle(s));
                } catch (IOException e) {
                    break;
                }
            }
        }, "assets-http");
        t.setDaemon(true);
        t.start();
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            BufferedReader in = new BufferedReader(
                    new InputStreamReader(sock.getInputStream(), "UTF-8"));
            String line = in.readLine();
            if (line == null) return;
            String[] parts = line.split(" ");
            if (parts.length < 2) return;
            String path = parts[1];
            String h;
            while ((h = in.readLine()) != null && !h.isEmpty()) {
                // 丢弃请求头
            }

            String raw = path.split("\\?")[0];
            if (raw.equals("/")) raw = "/index.html";
            String assetPath = raw.startsWith("/") ? raw.substring(1) : raw;

            byte[] data = null;
            try {
                data = readAsset(assetPath);
            } catch (IOException e) {
                data = null;
            }

            OutputStream out = sock.getOutputStream();
            if (data == null) {
                out.write(("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .getBytes("UTF-8"));
            } else {
                String head = "HTTP/1.1 200 OK\r\nContent-Type: " + mime(assetPath)
                        + "\r\nContent-Length: " + data.length
                        + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
                out.write(head.getBytes("UTF-8"));
                out.write(data);
            }
            out.flush();
        } catch (Exception e) {
            // 单个连接失败不影响其他
        }
    }

    private byte[] readAsset(String path) throws IOException {
        try (InputStream is = assets.open(path)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
            return bos.toByteArray();
        }
    }

    private String mime(String p) {
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    public void stop() {
        try {
            if (server != null) server.close();
        } catch (IOException e) {
            // ignore
        }
        pool.shutdownNow();
    }
}
