package com.github.catvod.spider;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public class WexAiDuBoKu extends com.github.catvod.crawler.Spider {
    public static java.lang.String a(java.lang.String str) {
        try {
            if (android.text.TextUtils.isEmpty(str)) {
                return "";
            }
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            int i = 0;
            while (i < str.length()) {
                int i2 = i + 10;
                sb.append((java.lang.CharSequence) new java.lang.StringBuilder(str.substring(i, java.lang.Math.min(i2, str.length()))).reverse());
                i = i2;
            }
            return new java.lang.String(android.util.Base64.decode(sb.toString().replace(".", "="), 0));
        } catch (java.lang.Throwable unused) {
            return "";
        }
    }

    public static java.lang.String b(int i, long j, int i2) {
        java.lang.String string;
        java.util.Random random = new java.util.Random((java.lang.System.currentTimeMillis() / 1000) + j);
        if (i2 == 33) {
            string = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        } else if (i2 == 88) {
            string = "XYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVW";
        } else {
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            for (int i3 = i2; i3 < i2 + 62; i3++) {
                sb.append((char) i3);
            }
            string = sb.toString();
        }
        java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
        for (int i4 = 0; i4 < i; i4++) {
            sb2.append(string.charAt(random.nextInt(string.length())));
        }
        return sb2.toString();
    }

    public static org.json.JSONObject c(java.lang.String str, java.lang.String str2, org.json.JSONArray jSONArray) throws org.json.JSONException {
        org.json.JSONObject jSONObjectT = com.github.catvod.spider.merge.b2.a.t("key", str, "name", str2);
        jSONObjectT.put("value", jSONArray);
        return jSONObjectT;
    }

    public static org.json.JSONArray d(org.json.JSONArray jSONArray, org.json.JSONArray jSONArray2, org.json.JSONArray jSONArray3, org.json.JSONArray jSONArray4) {
        org.json.JSONArray jSONArray5 = new org.json.JSONArray();
        jSONArray5.put(c("class", "类型", jSONArray));
        jSONArray5.put(c("area", "地区", jSONArray2));
        jSONArray5.put(c("year", "年份", jSONArray3));
        jSONArray5.put(c("lang", "语言", jSONArray4));
        jSONArray5.put(c("letter", "字母", h("A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z", "0~9")));
        org.json.JSONArray jSONArray6 = new org.json.JSONArray();
        jSONArray6.put(f("时间", ""));
        jSONArray6.put(f("人气", "人气"));
        jSONArray6.put(f("评分", "评分"));
        jSONArray5.put(c("by", "排序", jSONArray6));
        return jSONArray5;
    }

    public static java.util.HashMap e() {
        java.util.HashMap mapS = com.github.catvod.spider.merge.b2.a.s("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", "Connection", "Keep-Alive");
        mapS.put("Referer", "https://www.duboku.tv/");
        return mapS;
    }

    public static org.json.JSONObject f(java.lang.String str, java.lang.String str2) {
        return com.github.catvod.spider.merge.b2.a.t("n", str, "v", str2);
    }

    public static java.lang.String g() {
        long jCurrentTimeMillis = java.lang.System.currentTimeMillis() / 1000;
        int iNextInt = new java.util.Random(jCurrentTimeMillis).nextInt(800000000) % 800000001;
        java.lang.String strValueOf = java.lang.String.valueOf(java.lang.System.currentTimeMillis());
        java.lang.String str = (100000000 + iNextInt) + java.lang.String.valueOf(900000000 - iNextInt);
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        int iMin = java.lang.Math.min(str.length(), strValueOf.length());
        for (int i = 0; i < iMin; i++) {
            sb.append(str.charAt(i));
            sb.append(strValueOf.charAt(i));
        }
        if (str.length() > iMin) {
            sb.append(str.substring(iMin));
        }
        if (strValueOf.length() > iMin) {
            sb.append(strValueOf.substring(iMin));
        }
        return "?sign=" + b(60, 60 + jCurrentTimeMillis, 33) + "&ssid=" + android.util.Base64.encodeToString(sb.toString().getBytes(), 2).replace("=", ".") + "&token=" + b(38, jCurrentTimeMillis + 38, 88);
    }

    public static org.json.JSONArray h(java.lang.String... strArr) {
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        for (java.lang.String str : strArr) {
            jSONArray.put(f(str, str));
        }
        return jSONArray;
    }

    public static java.util.ArrayList i(org.json.JSONArray jSONArray) {
        boolean zContains;
        java.lang.String strOptString;
        java.util.ArrayList arrayList = new java.util.ArrayList();
        for (int i = 0; jSONArray != null && i < jSONArray.length(); i++) {
            org.json.JSONObject jSONObjectOptJSONObject = jSONArray.optJSONObject(i);
            if (jSONObjectOptJSONObject != null) {
                java.lang.String strOptString2 = jSONObjectOptJSONObject.optString("Name");
                if (!android.text.TextUtils.isEmpty(strOptString2)) {
                    try {
                        zContains = com.wexfnw.libso.LoadNiMa.contains(strOptString2);
                    } catch (java.lang.Throwable unused) {
                        zContains = false;
                    }
                    if (!zContains) {
                        if (jSONObjectOptJSONObject.has("Tag")) {
                            strOptString = jSONObjectOptJSONObject.optString("Tag");
                        } else if (jSONObjectOptJSONObject.has("Rating")) {
                            strOptString = jSONObjectOptJSONObject.optDouble("Rating") + "分";
                        } else {
                            strOptString = "";
                        }
                        arrayList.add(new com.github.catvod.spider.merge.l.k(a(jSONObjectOptJSONObject.optString("DId")), strOptString2, a(jSONObjectOptJSONObject.optString("TnId")), strOptString));
                    }
                }
            }
        }
        return arrayList;
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) {
        int i;
        java.util.HashMap map2 = new java.util.HashMap();
        if (map != null) {
            map2.putAll(map);
        }
        java.lang.String str3 = (java.lang.String) map2.get("cateId");
        if (str3 != null) {
            str = str3;
        }
        java.lang.String str4 = (java.lang.String) map2.get("area");
        if (str4 == null) {
            str4 = "";
        }
        java.lang.String str5 = (java.lang.String) map2.get("year");
        if (str5 == null) {
            str5 = "";
        }
        java.lang.String str6 = (java.lang.String) map2.get("by");
        if (str6 == null) {
            str6 = "";
        }
        java.lang.String str7 = (java.lang.String) map2.get("class");
        if (str7 == null) {
            str7 = "";
        }
        java.lang.String str8 = (java.lang.String) map2.get("lang");
        java.lang.String str9 = str8 != null ? str8 : "";
        if (android.text.TextUtils.isEmpty(str2)) {
            str2 = "1";
        }
        java.lang.StringBuilder sb = new java.lang.StringBuilder("https://api.dbokutv.com");
        java.lang.StringBuilder sbQ = com.github.catvod.spider.merge.b2.a.q("/vodshow/", str, "-", str4, "-");
        com.github.catvod.spider.merge.b2.a.u(sbQ, str6, "-", str7, "-");
        com.github.catvod.spider.merge.b2.a.u(sbQ, str9, "----", str2, "---");
        sbQ.append(str5);
        sb.append(sbQ.toString());
        sb.append(g());
        java.util.ArrayList arrayListI = i(new org.json.JSONObject(com.github.catvod.spider.merge.h0.d.o(sb.toString(), null, e())).optJSONArray("VodList"));
        try {
            i = java.lang.Integer.parseInt(str2);
        } catch (java.lang.Throwable unused) {
            i = 1;
        }
        return com.github.catvod.spider.merge.w0.a.e(arrayListI, i, arrayListI.size() >= 48 ? i + 1 : i, 48, Integer.MAX_VALUE);
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) {
        if (list == null || list.isEmpty()) {
            return com.github.catvod.spider.merge.l.h.d("缺少独播库参数");
        }
        java.lang.String str = list.get(0);
        org.json.JSONObject jSONObject = new org.json.JSONObject(com.github.catvod.spider.merge.h0.d.o("https://api.dbokutv.com" + str + g(), null, e()));
        com.github.catvod.spider.merge.l.k kVarC = com.github.catvod.spider.merge.w0.a.c(str);
        kVarC.j(jSONObject.optString("Name"));
        kVarC.k(a(jSONObject.optString("TnId")));
        kVarC.p(jSONObject.optString("ReleaseYear"));
        kVarC.g(jSONObject.optString("Description"));
        kVarC.h(jSONObject.optString("Director"));
        org.json.JSONArray jSONArrayOptJSONArray = jSONObject.optJSONArray("Actor");
        java.util.ArrayList arrayList = new java.util.ArrayList();
        for (int i = 0; jSONArrayOptJSONArray != null && i < jSONArrayOptJSONArray.length(); i++) {
            java.lang.String strOptString = jSONArrayOptJSONArray.optString(i);
            if (!android.text.TextUtils.isEmpty(strOptString)) {
                arrayList.add(strOptString);
            }
        }
        kVarC.e(android.text.TextUtils.join(",", arrayList));
        org.json.JSONArray jSONArrayOptJSONArray2 = jSONObject.optJSONArray("Playlist");
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        for (int i2 = 0; jSONArrayOptJSONArray2 != null && i2 < jSONArrayOptJSONArray2.length(); i2++) {
            org.json.JSONObject jSONObjectOptJSONObject = jSONArrayOptJSONArray2.optJSONObject(i2);
            if (jSONObjectOptJSONObject != null) {
                java.lang.String strOptString2 = jSONObjectOptJSONObject.optString("EpisodeName");
                if (android.text.TextUtils.isEmpty(strOptString2)) {
                    strOptString2 = "第" + (i2 + 1) + "集";
                }
                java.lang.StringBuilder sbO = com.github.catvod.spider.merge.b2.a.o(strOptString2, "$");
                sbO.append(a(jSONObjectOptJSONObject.optString("VId")));
                arrayList2.add(sbO.toString());
            }
        }
        if (!arrayList2.isEmpty()) {
            java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
            linkedHashMap.put(com.github.catvod.spider.merge.b0.f.q().o, android.text.TextUtils.join("#", arrayList2));
            kVarC.l(android.text.TextUtils.join("$$$", linkedHashMap.keySet()));
            kVarC.m(android.text.TextUtils.join("$$$", linkedHashMap.values()));
        }
        return com.github.catvod.spider.merge.l.h.p(kVarC);
    }

    public java.lang.String homeContent(boolean z) throws org.json.JSONException {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.util.List listAsList = java.util.Arrays.asList("1", "2", "3", "4", "21", "20", "13", "15", "14");
        java.util.List listAsList2 = java.util.Arrays.asList("电影", "电视剧", "综艺", "动漫", "短剧", "港剧", "陆剧", "日韩剧", "台泰剧");
        for (int i = 0; i < listAsList.size(); i++) {
            arrayList.add(new com.github.catvod.spider.merge.l.b((java.lang.String) listAsList.get(i), (java.lang.String) listAsList2.get(i), null));
        }
        org.json.JSONArray jSONArray = new org.json.JSONArray(com.github.catvod.spider.merge.h0.d.o("https://api.dbokutv.com/home" + g(), null, e()));
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        for (int i2 = 0; i2 < jSONArray.length(); i2++) {
            arrayList2.addAll(i(jSONArray.optJSONObject(i2) == null ? null : jSONArray.optJSONObject(i2).optJSONArray("VodList")));
        }
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        org.json.JSONArray jSONArrayD = d(h("喜剧", "爱情", "恐怖", "动作", "科幻", "剧情", "警匪", "战争", "犯罪", "动画", "奇幻", "武侠", "冒险", "悬疑", "惊悚", "古装", "同性"), h("大陆", "香港", "台湾", "韩国", "英国", "法国", "加拿大", "澳大利亚"), h("2025", "2024", "2023", "2022", "2021", "2020", "2019"), h("国语", "粤语", "韩语", "英语", "法语"));
        org.json.JSONArray jSONArrayD2 = d(h("悬疑", "武侠", "科幻", "都市", "爱情", "古装", "战争", "青春", "偶像", "喜剧", "家庭", "奇幻", "剧情", "乡村", "年代", "警匪", "谍战", "历险", "罪案", "宫廷", "经典", "动作", "惊悚", "历史", "穿越", "同性"), h("大陆", "香港", "台湾", "韩国", "日本", "新加坡", "泰国"), h("2025", "2024", "2023", "2022", "2021", "2020", "2019", "2018", "2017", "更早"), h("国语", "粤语", "韩语", "泰语", "日语"));
        org.json.JSONArray jSONArrayD3 = d(h("真人秀", "选秀", "竞演", "情感", "旅游", "音乐", "美食", "纪实", "生活", "游戏互动", "竞技", "搞笑", "脱口秀"), h("大陆", "韩国"), h("2025", "2024", "2023", "2022", "2021", "2020", "2019", "更早"), h("国语", "韩语"));
        jSONObject.put("1", jSONArrayD);
        jSONObject.put("2", jSONArrayD2);
        jSONObject.put("3", jSONArrayD3);
        jSONObject.put("4", jSONArrayD2);
        jSONObject.put("13", jSONArrayD2);
        jSONObject.put("14", jSONArrayD2);
        jSONObject.put("15", jSONArrayD2);
        jSONObject.put("20", jSONArrayD2);
        jSONObject.put("21", jSONArrayD2);
        return com.github.catvod.spider.merge.l.h.w(arrayList, arrayList2, jSONObject);
    }

    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        if (android.text.TextUtils.isEmpty(str2)) {
            return com.github.catvod.spider.merge.l.h.d("独播库播放参数为空");
        }
        java.lang.String strA = a(new org.json.JSONObject(com.github.catvod.spider.merge.h0.d.o("https://api.dbokutv.com" + str2 + g(), null, e())).optString("HId"));
        if (android.text.TextUtils.isEmpty(strA)) {
            return com.github.catvod.spider.merge.l.h.d("独播库播放地址为空");
        }
        com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
        hVar.b(com.github.catvod.spider.merge.h.c.c());
        hVar.z(strA);
        java.util.HashMap map = new java.util.HashMap();
        map.put("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36");
        map.put("Origin", "https://w.duboku.io");
        map.put("Referer", "https://w.duboku.io/");
        hVar.g(map);
        if (strA.toLowerCase().contains(".m3u8")) {
            hVar.j();
        }
        return hVar.toString();
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) {
        return searchContent(str, z, "1");
    }

    public java.lang.String searchContent(java.lang.String str, boolean z, java.lang.String str2) {
        if (android.text.TextUtils.isEmpty(str)) {
            return com.github.catvod.spider.merge.w0.a.d();
        }
        return com.github.catvod.spider.merge.l.h.v(i(new org.json.JSONArray(com.github.catvod.spider.merge.h0.d.o("https://api.dbokutv.com/vodsearch" + g() + "&wd=" + java.net.URLEncoder.encode(str, "UTF-8"), null, e()))));
    }
}
