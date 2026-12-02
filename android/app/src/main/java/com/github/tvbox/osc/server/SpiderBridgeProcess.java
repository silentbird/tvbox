package com.github.tvbox.osc.server;

import android.os.Build;
import android.text.TextUtils;

import com.github.catvod.crawler.JarLoader;
import com.github.catvod.crawler.Spider;
import com.github.catvod.crawler.SpiderNull;
import com.github.tvbox.osc.api.ApiConfig;
import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

import fi.iki.elonen.NanoHTTPD;

/**
 * 供 Web 端调用的 Android JAR Spider HTTP 桥接接口：
 * - GET  /bridge/health
 * - POST /bridge/spider
 */
public class SpiderBridgeProcess implements RequestProcess {

    private static final String MIME_JSON = "application/json; charset=utf-8";
    private final Gson gson = new Gson();

    @Override
    public boolean isRequest(NanoHTTPD.IHTTPSession session, String fileName) {
        return "/bridge/health".equals(fileName) || "/bridge/spider".equals(fileName);
    }

    @Override
    public NanoHTTPD.Response doResponse(
            NanoHTTPD.IHTTPSession session,
            String fileName,
            Map<String, String> params,
            Map<String, String> files
    ) {
        if ("/bridge/health".equals(fileName)) {
            return handleHealth();
        }
        if ("/bridge/spider".equals(fileName)) {
            return handleSpider(files);
        }
        return jsonError(NanoHTTPD.Response.Status.NOT_FOUND, "Unknown bridge route");
    }

    private NanoHTTPD.Response handleHealth() {
        JarLoader loader = ApiConfig.get().getJarLoader();
        JsonObject out = new JsonObject();
        out.addProperty("ok", true);
        out.addProperty("port", RemoteServer.serverPort);
        out.addProperty("loadedJars", loader.getLoadedJarCount());
        out.addProperty("loadedSpiders", loader.getLoadedSpiderCount());
        out.addProperty("androidVersion", Build.VERSION.RELEASE);
        out.addProperty("sdkInt", Build.VERSION.SDK_INT);
        out.addProperty("abi", Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "unknown");
        return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, MIME_JSON, gson.toJson(out));
    }

    private NanoHTTPD.Response handleSpider(Map<String, String> files) {
        try {
            String rawBody = files != null ? files.get("postData") : null;
            if (TextUtils.isEmpty(rawBody)) {
                return jsonError(NanoHTTPD.Response.Status.BAD_REQUEST, "Empty JSON request body");
            }

            JsonObject body = JsonParser.parseString(rawBody).getAsJsonObject();
            String method = getStr(body, "method");
            if (TextUtils.isEmpty(method)) {
                return jsonError(NanoHTTPD.Response.Status.BAD_REQUEST, "Missing method");
            }

            JarLoader loader = ApiConfig.get().getJarLoader();
            if ("clear".equals(method)) {
                loader.clear();
                JsonObject out = new JsonObject();
                out.addProperty("ok", true);
                return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, MIME_JSON, gson.toJson(out));
            }

            JsonObject site = body.has("site") && body.get("site").isJsonObject()
                    ? body.getAsJsonObject("site")
                    : null;
            if (site == null) {
                return jsonError(NanoHTTPD.Response.Status.BAD_REQUEST, "Missing site object");
            }

            String key = getStr(site, "key");
            String api = getStr(site, "api");
            String ext = getStr(site, "ext");
            String jar = getStr(site, "jar");

            if (TextUtils.isEmpty(api)) {
                return jsonError(NanoHTTPD.Response.Status.BAD_REQUEST, "Missing site.api");
            }

            Spider spider = loader.getSpider(key, api, ext, jar);
            if (spider == null || spider instanceof SpiderNull) {
                return jsonError(
                        NanoHTTPD.Response.Status.INTERNAL_ERROR,
                        "Android JarLoader 无法加载爬虫 (" + api + ")，请确认 JAR 地址可访问"
                );
            }

            JsonObject args = body.has("args") && body.get("args").isJsonObject()
                    ? body.getAsJsonObject("args")
                    : new JsonObject();

            String resultText;
            switch (method) {
                case "home": {
                    boolean filter = !args.has("filter") || args.get("filter").getAsBoolean();
                    resultText = spider.homeContent(filter);
                    resultText = mergeHomeVideoIfEmpty(spider, resultText);
                    break;
                }
                case "category": {
                    String tid = getStr(args, "tid");
                    String page = args.has("page") ? args.get("page").getAsString() : "1";
                    boolean filter = args.has("filter") && args.get("filter").getAsBoolean();
                    HashMap<String, String> extend = new HashMap<>();
                    if (args.has("extend") && args.get("extend").isJsonObject()) {
                        for (Map.Entry<String, JsonElement> e : args.getAsJsonObject("extend").entrySet()) {
                            if (e.getValue() != null && !e.getValue().isJsonNull()) {
                                extend.put(e.getKey(), e.getValue().getAsString());
                            }
                        }
                    }
                    resultText = spider.categoryContent(tid, page, filter, extend);
                    break;
                }
                case "detail": {
                    String id = getStr(args, "id");
                    resultText = spider.detailContent(Collections.singletonList(id));
                    break;
                }
                case "search": {
                    String keyword = getStr(args, "keyword");
                    boolean quick = args.has("quick") && args.get("quick").getAsBoolean();
                    String page = args.has("page") ? args.get("page").getAsString() : "1";
                    if ("1".equals(page) || TextUtils.isEmpty(page)) {
                        resultText = spider.searchContent(keyword, quick);
                    } else {
                        resultText = spider.searchContent(keyword, quick, page);
                    }
                    break;
                }
                case "play": {
                    String flag = getStr(args, "flag");
                    String id = getStr(args, "id");
                    resultText = spider.playerContent(flag, id, new ArrayList<>());
                    break;
                }
                default:
                    return jsonError(NanoHTTPD.Response.Status.BAD_REQUEST, "Unsupported method: " + method);
            }

            JsonObject out = new JsonObject();
            out.addProperty("ok", true);
            out.addProperty("proxyPort", RemoteServer.serverPort);
            if (!TextUtils.isEmpty(resultText)) {
                try {
                    out.add("data", JsonParser.parseString(resultText));
                } catch (Throwable ignored) {
                    out.addProperty("raw", resultText);
                }
            } else {
                out.add("data", new JsonObject());
            }
            return NanoHTTPD.newFixedLengthResponse(NanoHTTPD.Response.Status.OK, MIME_JSON, gson.toJson(out));
        } catch (Throwable th) {
            th.printStackTrace();
            return jsonError(
                    NanoHTTPD.Response.Status.INTERNAL_ERROR,
                    th.getMessage() != null ? th.getMessage() : th.getClass().getSimpleName()
            );
        }
    }

    private String mergeHomeVideoIfEmpty(Spider spider, String homeText) {
        try {
            JsonObject obj = TextUtils.isEmpty(homeText)
                    ? new JsonObject()
                    : JsonParser.parseString(homeText).getAsJsonObject();
            boolean hasList = obj.has("list") && obj.get("list").isJsonArray() && obj.getAsJsonArray("list").size() > 0;
            if (!hasList) {
                String hvText = spider.homeVideoContent();
                if (!TextUtils.isEmpty(hvText)) {
                    JsonObject hv = JsonParser.parseString(hvText).getAsJsonObject();
                    if (hv.has("list") && hv.get("list").isJsonArray()) {
                        obj.add("list", hv.getAsJsonArray("list"));
                        return gson.toJson(obj);
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return homeText;
    }

    private String getStr(JsonObject obj, String key) {
        if (obj == null || !obj.has(key) || obj.get(key).isJsonNull()) return "";
        try {
            return obj.get(key).getAsString();
        } catch (Throwable ignored) {
            return obj.get(key).toString();
        }
    }

    private NanoHTTPD.Response jsonError(NanoHTTPD.Response.Status status, String message) {
        JsonObject out = new JsonObject();
        out.addProperty("ok", false);
        out.addProperty("error", message == null ? "Unknown error" : message);
        return NanoHTTPD.newFixedLengthResponse(status, MIME_JSON, gson.toJson(out));
    }
}
