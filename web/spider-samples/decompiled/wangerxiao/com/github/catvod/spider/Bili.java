package com.github.catvod.spider;

/* JADX INFO: compiled from: r8-map-id-965a0e50ca940651838d05ffe705b4d4f364170b53fd767c227eace650f76f7e */
/* JADX INFO: loaded from: /tmp/spider-analysis/wex_classes.dex */
public class Bili extends com.github.catvod.crawler.Spider {
    public static java.lang.String e;
    public com.github.catvod.spider.merge.z0.s a;
    public boolean b;
    public boolean c;
    public com.github.catvod.spider.merge.o.j d;

    public static java.lang.String a(com.github.catvod.spider.merge.o.c cVar, java.lang.String str) {
        java.lang.String str2 = cVar.g() + "_" + cVar.c();
        java.lang.String str3 = cVar.h().split("/")[0];
        java.lang.String strReplace = cVar.b().replace("&", "&amp;");
        java.util.Locale.getDefault();
        java.lang.String strA = cVar.a();
        java.lang.String strD = cVar.d();
        java.lang.String strH = cVar.h();
        java.lang.String strK = cVar.k();
        java.lang.String strA2 = cVar.j().a();
        java.lang.String strB = cVar.j().b();
        java.lang.StringBuilder sbQ = com.github.catvod.spider.merge.b2.a.q("<AdaptationSet>\n<ContentComponent contentType=\"", str3, "\"/>\n<Representation id=\"", str2, "\" bandwidth=\"");
        com.github.catvod.spider.merge.b2.a.u(sbQ, strA, "\" codecs=\"", strD, "\" mimeType=\"");
        com.github.catvod.spider.merge.b2.a.u(sbQ, strH, "\" ", str, " startWithSAP=\"");
        com.github.catvod.spider.merge.b2.a.u(sbQ, strK, "\">\n<BaseURL>", strReplace, "</BaseURL>\n<SegmentBase indexRange=\"");
        return com.github.catvod.spider.merge.b2.a.l(sbQ, strA2, "\">\n<Initialization range=\"", strB, "\"/>\n</SegmentBase>\n</Representation>\n</AdaptationSet>");
    }

    public static java.util.HashMap b() {
        java.util.HashMap mapS = com.github.catvod.spider.merge.b2.a.s("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", "Referer", "https://www.bilibili.com");
        java.lang.String str = e;
        if (str != null) {
            mapS.put("cookie", str);
        }
        return mapS;
    }

    public static java.lang.String c(com.github.catvod.spider.merge.o.c cVar) {
        if (cVar.h().startsWith("video")) {
            java.util.Locale.getDefault();
            return a(cVar, com.github.catvod.spider.merge.b2.a.l(com.github.catvod.spider.merge.b2.a.q("height='", cVar.f(), "' width='", cVar.l(), "' frameRate='"), cVar.e(), "' sar='", cVar.i(), "'"));
        }
        if (!cVar.h().startsWith("audio")) {
            return "";
        }
        java.util.HashMap mapS = com.github.catvod.spider.merge.b2.a.s("30280", "192000", "30232", "132000");
        mapS.put("30216", "64000");
        return a(cVar, java.lang.String.format("numChannels='2' sampleRate='%s'", mapS.get(cVar.g())));
    }

    public static void d() {
        java.lang.String strI = com.github.catvod.spider.merge.y0.e.I("Wex_bili_cookie", "");
        e = strI;
        if (android.text.TextUtils.isEmpty(strI)) {
            e = "";
        }
    }

    public static java.lang.Object[] proxy(java.util.Map<java.lang.String, java.lang.String> map) {
        java.lang.String str = map.get("aid");
        java.lang.String str2 = map.get("cid");
        java.lang.String str3 = map.get("qn");
        com.github.catvod.spider.merge.o.a aVarD = com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o(com.github.catvod.spider.merge.b2.a.j(com.github.catvod.spider.merge.b2.a.q("https://api.bilibili.com/x/player/playurl?avid=", str, "&cid=", str2, "&qn="), str3, "&fnval=4048&fourk=1"), null, b())).a().d();
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
        for (com.github.catvod.spider.merge.o.c cVar : aVarD.a()) {
            java.util.HashMap mapS = com.github.catvod.spider.merge.b2.a.s("30280", "192000", "30232", "132000");
            mapS.put("30216", "64000");
            java.util.Iterator it = mapS.keySet().iterator();
            while (it.hasNext()) {
                if (cVar.g().equals((java.lang.String) it.next())) {
                    sb2.append(c(cVar));
                }
            }
        }
        for (com.github.catvod.spider.merge.o.c cVar2 : aVarD.d()) {
            if (cVar2.g().equals(str3)) {
                sb.append(c(cVar2));
            }
        }
        java.lang.String string = sb.toString();
        java.lang.String string2 = sb2.toString();
        java.util.Locale.getDefault();
        java.lang.String strB = aVarD.b();
        java.lang.String strC = aVarD.c();
        java.lang.String strB2 = aVarD.b();
        java.lang.StringBuilder sbQ = com.github.catvod.spider.merge.b2.a.q("<MPD xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xmlns=\"urn:mpeg:dash:schema:mpd:2011\" xsi:schemaLocation=\"urn:mpeg:dash:schema:mpd:2011 DASH-MPD.xsd\" type=\"static\" mediaPresentationDuration=\"PT", strB, "S\" minBufferTime=\"PT", strC, "S\" profiles=\"urn:mpeg:dash:profile:isoff-on-demand:2011\">\n<Period duration=\"PT");
        com.github.catvod.spider.merge.b2.a.u(sbQ, strB2, "S\" start=\"PT0S\">\n", string, "\n");
        return new java.lang.Object[]{200, "application/dash+xml", new java.io.ByteArrayInputStream(com.github.catvod.spider.merge.b2.a.j(sbQ, string2, "\n</Period>\n</MPD>").getBytes())};
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) {
        if (str.endsWith("/{pg}")) {
            java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
            linkedHashMap.put("mid", str.split("/")[0]);
            linkedHashMap.put("pn", str2);
            java.util.ArrayList arrayList = new java.util.ArrayList();
            java.util.Iterator it = com.github.catvod.spider.merge.o.g.a(com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o("https://api.bilibili.com/x/space/wbi/arc/search?" + this.d.b(linkedHashMap), null, b())).a().g().d().j("vlist")).iterator();
            while (it.hasNext()) {
                arrayList.add(((com.github.catvod.spider.merge.o.g) it.next()).b());
            }
            return com.github.catvod.spider.merge.l.h.v(arrayList);
        }
        java.lang.String str3 = map.containsKey("order") ? map.get("order") : "totalrank";
        java.lang.String str4 = map.containsKey("duration") ? map.get("duration") : "0";
        if (map.containsKey("tid")) {
            java.lang.StringBuilder sbO = com.github.catvod.spider.merge.b2.a.o(str, " ");
            sbO.append(map.get("tid"));
            str = sbO.toString();
        }
        java.lang.StringBuilder sb = new java.lang.StringBuilder("https://api.bilibili.com/x/web-interface/wbi/search/type?qv_id=");
        sb.append(com.github.catvod.spider.merge.y0.e.q0(32));
        sb.append("&search_type=video&web_location=1430654&w_rid=");
        sb.append(com.github.catvod.spider.merge.y0.e.q0(32));
        sb.append("&page_size=42&keyword=");
        sb.append(java.net.URLEncoder.encode(str));
        sb.append("&order=");
        sb.append(str3);
        sb.append("&duration=");
        com.github.catvod.spider.merge.o.h hVarB = com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o(com.github.catvod.spider.merge.b2.a.k(sb, str4, "&page=", str2), null, com.github.catvod.spider.merge.b2.a.s("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", "Referer", "https://www.bilibili.com")));
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        java.util.Iterator it2 = com.github.catvod.spider.merge.o.g.a(hVarB.a().k()).iterator();
        while (it2.hasNext()) {
            arrayList2.add(((com.github.catvod.spider.merge.o.g) it2.next()).b());
        }
        return com.github.catvod.spider.merge.l.h.v(arrayList2);
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) {
        if (!this.b) {
            com.github.catvod.spider.merge.o.b bVarA = com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o("https://api.bilibili.com/x/web-interface/nav", null, b())).a();
            this.b = bVarA.o();
            this.c = bVarA.p();
            this.d = bVarA.n();
        }
        java.lang.String[] strArrSplit = list.get(0).split("@");
        java.lang.String str = strArrSplit[0];
        java.lang.String str2 = strArrSplit[1];
        com.github.catvod.spider.merge.o.b bVarA2 = com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o(com.github.catvod.spider.merge.b2.a.w("https://api.bilibili.com/x/web-interface/view?aid=", str2), null, b())).a();
        com.github.catvod.spider.merge.l.k kVar = new com.github.catvod.spider.merge.l.k();
        kVar.i(list.get(0));
        kVar.k(bVarA2.j());
        kVar.j(bVarA2.l());
        kVar.d(bVarA2.m());
        kVar.g(bVarA2.e());
        kVar.h(bVarA2.h().a());
        kVar.n((bVarA2.f().longValue() / 60) + "分钟");
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        java.lang.StringBuilder sbP = com.github.catvod.spider.merge.b2.a.p("https://api.bilibili.com/x/player/playurl?avid=", str2, "&cid=");
        sbP.append(bVarA2.c());
        sbP.append("&qn=127&fnval=4048&fourk=1");
        com.github.catvod.spider.merge.o.b bVarA3 = com.github.catvod.spider.merge.o.h.b(com.github.catvod.spider.merge.h0.d.o(sbP.toString(), null, b())).a();
        for (int i = 0; i < bVarA3.b().size(); i++) {
            int iIntValue = ((java.lang.Integer) bVarA3.b().get(i)).intValue();
            if ((this.b || iIntValue <= 32) && (this.c || iIntValue <= 80)) {
                arrayList2.add((java.lang.Integer) bVarA3.b().get(i));
                arrayList.add((java.lang.String) bVarA3.a().get(i));
            }
        }
        java.util.ArrayList arrayList3 = new java.util.ArrayList();
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        for (com.github.catvod.spider.merge.o.e eVar : bVarA2.i()) {
            arrayList3.add(eVar.b() + "$" + str2 + org.slf4j.Marker.ANY_NON_NULL_MARKER + eVar.a() + org.slf4j.Marker.ANY_NON_NULL_MARKER + android.text.TextUtils.join(":", arrayList2) + org.slf4j.Marker.ANY_NON_NULL_MARKER + android.text.TextUtils.join(":", arrayList));
        }
        linkedHashMap.put("B站", android.text.TextUtils.join("#", arrayList3));
        java.util.ArrayList arrayList4 = new java.util.ArrayList();
        com.github.catvod.spider.merge.z0.o oVarK = com.github.catvod.spider.merge.y0.e.n0(com.github.catvod.spider.merge.h0.d.o(com.github.catvod.spider.merge.b2.a.w("https://api.bilibili.com/x/web-interface/archive/related?bvid=", str), null, b())).d().k("data");
        for (int i2 = 0; i2 < oVarK.a.size(); i2++) {
            com.github.catvod.spider.merge.z0.s sVarD = oVarK.i(i2).d();
            arrayList4.add(sVarD.j("title").h() + "$" + sVarD.j("aid").b() + org.slf4j.Marker.ANY_NON_NULL_MARKER + sVarD.j("cid").b() + org.slf4j.Marker.ANY_NON_NULL_MARKER + android.text.TextUtils.join(":", arrayList2) + org.slf4j.Marker.ANY_NON_NULL_MARKER + android.text.TextUtils.join(":", arrayList));
        }
        linkedHashMap.put("相关", android.text.TextUtils.join("#", arrayList4));
        kVar.l(android.text.TextUtils.join("$$$", linkedHashMap.keySet()));
        kVar.m(android.text.TextUtils.join("$$$", linkedHashMap.values()));
        return com.github.catvod.spider.merge.l.h.p(kVar);
    }

    public java.lang.String homeContent(boolean z) {
        d();
        java.lang.String str = null;
        if (this.a.a.containsKey("json")) {
            return com.github.catvod.spider.merge.h0.d.o(this.a.j("json").h(), null, null);
        }
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        java.lang.String[] strArrSplit = this.a.j("type").h().split("#");
        int length = strArrSplit.length;
        int i = 0;
        while (i < length) {
            java.lang.String str2 = strArrSplit[i];
            arrayList.add(new com.github.catvod.spider.merge.l.b(str2, str2, str));
            java.util.ArrayList arrayList2 = new java.util.ArrayList();
            arrayList2.add(new com.github.catvod.spider.merge.l.e("order", "排序", java.util.Arrays.asList(new com.github.catvod.spider.merge.l.d("预设", "totalrank"), new com.github.catvod.spider.merge.l.d("最多点击", "click"), new com.github.catvod.spider.merge.l.d("最新发布", "pubdate"), new com.github.catvod.spider.merge.l.d("最多弹幕", "dm"), new com.github.catvod.spider.merge.l.d("最多收藏", "stow"))));
            arrayList2.add(new com.github.catvod.spider.merge.l.e("duration", "时长", java.util.Arrays.asList(new com.github.catvod.spider.merge.l.d("全部时长", "0"), new com.github.catvod.spider.merge.l.d("60分钟以上", "4"), new com.github.catvod.spider.merge.l.d("30~60分钟", "3"), new com.github.catvod.spider.merge.l.d("10~30分钟", "2"), new com.github.catvod.spider.merge.l.d("10分钟以下", "1"))));
            linkedHashMap.put(str2, arrayList2);
            i++;
            str = null;
        }
        return com.github.catvod.spider.merge.l.h.t(arrayList, linkedHashMap);
    }

    public void init(android.content.Context context, java.lang.String str) {
        this.a = com.github.catvod.spider.merge.y0.e.w0(str);
        d();
    }

    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        java.lang.String[] strArrSplit = str2.split("\\+");
        java.lang.String str3 = strArrSplit[0];
        java.lang.String str4 = strArrSplit[1];
        java.lang.String[] strArrSplit2 = strArrSplit[3].split(":");
        java.lang.String[] strArrSplit3 = strArrSplit[2].split(":");
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.lang.String strConcat = "https://api.bilibili.com/x/v1/dm/list.so?oid=".concat(str4);
        for (int i = 0; i < strArrSplit2.length; i++) {
            arrayList.add(strArrSplit2[i]);
            arrayList.add("proxy://do=bili&aid=" + str3 + "&cid=" + str4 + "&qn=" + strArrSplit3[i] + "&type=mpd");
        }
        com.github.catvod.spider.merge.l.h hVar = new com.github.catvod.spider.merge.l.h();
        hVar.A(arrayList);
        hVar.b(strConcat);
        hVar.c();
        hVar.g(b());
        return hVar.toString();
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) {
        d();
        return categoryContent(str, "1", true, new java.util.HashMap<>());
    }

    public java.lang.String searchContent(java.lang.String str, boolean z, java.lang.String str2) {
        d();
        return categoryContent(str, str2, true, new java.util.HashMap<>());
    }
}
