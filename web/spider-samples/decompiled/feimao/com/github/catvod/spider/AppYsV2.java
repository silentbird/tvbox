package com.github.catvod.spider;

/* JADX INFO: loaded from: /private/tmp/spider-analysis/feimao/classes.dex */
public class AppYsV2 extends com.github.catvod.crawler.Spider {
    private static final java.util.regex.Pattern c = java.util.regex.Pattern.compile("api\\.php/.*?/vod");
    private static final java.util.regex.Pattern d;
    private static final java.util.regex.Pattern e;
    protected static final java.util.regex.Pattern[] f;
    protected final java.util.HashMap<java.lang.String, java.util.ArrayList<java.lang.String>> a = new java.util.HashMap<>();
    private java.lang.String[] b = null;

    static {
        java.util.regex.Pattern.compile("api\\.php/.+?\\.vod");
        java.util.regex.Pattern.compile("/.+\\?.+=");
        d = java.util.regex.Pattern.compile(".*(url|v|vid|php\\?id)=");
        e = java.util.regex.Pattern.compile("https?://[^/]*");
        f = new java.util.regex.Pattern[]{java.util.regex.Pattern.compile("player=new"), java.util.regex.Pattern.compile("<div id=\"video\""), java.util.regex.Pattern.compile("<div id=\"[^\"]*?player\""), java.util.regex.Pattern.compile("//视频链接"), java.util.regex.Pattern.compile("HlsJsPlayer\\("), java.util.regex.Pattern.compile("<iframe[\\s\\S]*?src=\"[^\"]+?\""), java.util.regex.Pattern.compile("<video[\\s\\S]*?src=\"[^\"]+?\"")};
    }

    private void a(org.json.JSONObject jSONObject, java.lang.String str, java.util.ArrayList<org.json.JSONArray> arrayList) {
        java.util.Iterator<java.lang.String> itKeys = jSONObject.keys();
        while (itKeys.hasNext()) {
            java.lang.String next = itKeys.next();
            try {
                java.lang.Object obj = jSONObject.get(next);
                if (next.equals(str) && (obj instanceof org.json.JSONArray)) {
                    arrayList.add((org.json.JSONArray) obj);
                }
                if (obj instanceof org.json.JSONObject) {
                    a((org.json.JSONObject) obj, str, arrayList);
                } else if (obj instanceof org.json.JSONArray) {
                    org.json.JSONArray jSONArray = (org.json.JSONArray) obj;
                    for (int i = 0; i < jSONArray.length(); i++) {
                        a(jSONArray.getJSONObject(i), str, arrayList);
                    }
                }
            } catch (org.json.JSONException e2) {
                com.github.catvod.crawler.SpiderDebug.log(e2);
            }
        }
    }

    /* JADX WARN: Type inference failed for: r14v0 */
    /* JADX WARN: Type inference failed for: r14v15 */
    private void b(java.lang.String str, org.json.JSONObject jSONObject, org.json.JSONObject jSONObject2, java.lang.String str2) throws org.json.JSONException {
        int i;
        int i2;
        java.lang.String str3;
        java.lang.StringBuilder sb;
        java.lang.String strGroup;
        com.github.catvod.spider.AppYsV2 appYsV2 = this;
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.util.ArrayList arrayList2 = new java.util.ArrayList();
        int i3 = 8;
        int i4 = 11;
        char c2 = '\t';
        char c3 = 7;
        int i5 = 4;
        if (str.contains("api.php/app/")) {
            org.json.JSONObject jSONObject3 = jSONObject.getJSONObject("data");
            jSONObject2.put("vod_id", jSONObject3.optString("vod_id", str2));
            com.github.catvod.spider.merge.p001b.x.d(new byte[]{12, 51, 34, 124, -96, 7, 94, -49}, new byte[]{122, 92, 70, 35, -50, 102, 51, -86}, jSONObject3, jSONObject2, "vod_name");
            com.github.catvod.spider.merge.p001b.x.d(new byte[]{46, 49, 99, -53, 24, -20, -121}, new byte[]{88, 94, 7, -108, 104, -123, -28, -21}, jSONObject3, jSONObject2, "vod_pic");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-80, 95, 123, 45, 84, 123, 119, -116, -75}, new byte[]{-58, 48, 31, 114, 55, 23, 22, -1}, jSONObject3, jSONObject2, "type_name");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-35, 126, -66, -19, -86, 54, -65, -40}, new byte[]{-85, 17, -38, -78, -45, 83, -34, -86}, jSONObject3, jSONObject2, "vod_year");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{28, -9, 18, -23, -114, -99, 36, 55}, new byte[]{106, -104, 118, -74, -17, -17, 65, 86}, jSONObject3, jSONObject2, "vod_area");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{75, 111, -79, 44, 19, 69, 85, -51, 79, 107, -90}, new byte[]{61, 0, -43, 115, 97, 32, 56, -84}, jSONObject3, jSONObject2, "vod_remarks");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{47, -106, 3, 1, -48, -96, 72, -104, 43}, new byte[]{89, -7, 103, 94, -79, -61, 60, -9}, jSONObject3, jSONObject2, "vod_actor");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{96, -76, -69, -46, -45, -45, -118, 126, 117, -81, -80, -1}, new byte[]{22, -37, -33, -115, -73, -70, -8, 27}, jSONObject3, jSONObject2, "vod_director");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-34, -8, -48, 50, 37, 81, 122, 88, -51, -7, -64}, new byte[]{-88, -105, -76, 109, 70, 62, 20, 44}, jSONObject3, jSONObject2, "vod_content");
            org.json.JSONArray jSONArray = jSONObject3.getJSONArray("vod_url_with_player");
            for (int i6 = 0; i6 < jSONArray.length(); i6++) {
                org.json.JSONObject jSONObject4 = jSONArray.getJSONObject(i6);
                java.lang.String strTrim = jSONObject4.optString("code").trim();
                if (strTrim.isEmpty()) {
                    strTrim = jSONObject4.getString("name").trim();
                }
                arrayList2.add(strTrim);
                arrayList.add(jSONObject4.getString("url"));
                java.lang.String strTrim2 = jSONObject4.optString("parse_api").trim();
                java.util.ArrayList<java.lang.String> arrayList3 = appYsV2.a.get(strTrim);
                if (arrayList3 == null) {
                    arrayList3 = new java.util.ArrayList<>();
                    appYsV2.a.put(strTrim, arrayList3);
                }
                if (!strTrim2.isEmpty() && !arrayList3.contains(strTrim2)) {
                    arrayList3.add(strTrim2);
                }
            }
        } else {
            if (!str.contains("xgapp")) {
                if (str.contains(".vod")) {
                    org.json.JSONObject jSONObject5 = jSONObject.getJSONObject("data");
                    jSONObject2.put("vod_id", jSONObject5.optString("vod_id", str2));
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{123, 59, 70, -73, -79, -63, 28, -127}, new byte[]{13, 84, 34, -24, -33, -96, 113, -28}, jSONObject5, jSONObject2, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-101, 59, -14, -102, 80, 6, -125}, new byte[]{-19, 84, -106, -59, 32, 111, -32, -9}, jSONObject5, jSONObject2, "vod_pic");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{14, -91, 71, -6, -23, 79, 37, 30, 11}, new byte[]{120, -54, 35, -91, -118, 35, 68, 109}, jSONObject5, jSONObject2, "type_name");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-121, 62, 68, -65, -128, 3, 115, -76}, new byte[]{-15, 81, 32, -32, -7, 102, 18, -58}, jSONObject5, jSONObject2, "vod_year");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{67, 60, -54, 106, -123, -59, -17, -113}, new byte[]{53, 83, -82, 53, -28, -73, -118, -18}, jSONObject5, jSONObject2, "vod_area");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-79, 98, 35, -66, 54, -22, -63, 72, -75, 102, 52}, new byte[]{-57, 13, 71, -31, 68, -113, -84, 41}, jSONObject5, jSONObject2, "vod_remarks");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{111, 58, -127, 25, 125, -22, -1, -107, 107}, new byte[]{25, 85, -27, 70, 28, -119, -117, -6}, jSONObject5, jSONObject2, "vod_actor");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{77, 110, 16, -92, 78, -30, 70, 23, 88, 117, 27, -119}, new byte[]{59, 1, 116, -5, 42, -117, 52, 114}, jSONObject5, jSONObject2, "vod_director");
                    com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{49, 83, -97, 24, 44, 75, 61, -76, 34, 82, -113}, new byte[]{71, 60, -5, 71, 79, 36, 83, -64}, jSONObject5, jSONObject2, "vod_content");
                    org.json.JSONArray jSONArray2 = jSONObject5.getJSONArray("vod_play_list");
                    int i7 = 0;
                    while (i7 < jSONArray2.length()) {
                        org.json.JSONObject jSONObject6 = jSONArray2.getJSONObject(i7);
                        byte[] bArr = new byte[i4];
                        // fill-array-data instruction
                        bArr[0] = -128;
                        bArr[1] = 19;
                        bArr[2] = 53;
                        bArr[3] = 122;
                        bArr[4] = 90;
                        bArr[5] = 59;
                        bArr[6] = 101;
                        bArr[7] = -119;
                        bArr[8] = -98;
                        bArr[9] = 25;
                        bArr[10] = 59;
                        byte[] bArr2 = new byte[i3];
                        // fill-array-data instruction
                        bArr2[0] = -16;
                        bArr2[1] = 127;
                        bArr2[2] = 84;
                        bArr2[3] = 3;
                        bArr2[4] = 63;
                        bArr2[5] = 73;
                        bArr2[6] = 58;
                        bArr2[7] = -32;
                        org.json.JSONObject jSONObject7 = jSONObject6.getJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2));
                        byte[] bArr3 = new byte[i5];
                        // fill-array-data instruction
                        bArr3[0] = -63;
                        bArr3[1] = -24;
                        bArr3[2] = -1;
                        bArr3[3] = -78;
                        byte[] bArr4 = new byte[i3];
                        // fill-array-data instruction
                        bArr4[0] = -89;
                        bArr4[1] = -102;
                        bArr4[2] = -112;
                        bArr4[3] = -33;
                        bArr4[4] = -88;
                        bArr4[5] = 34;
                        bArr4[6] = 118;
                        bArr4[7] = -31;
                        java.lang.String strTrim3 = jSONObject7.optString(com.github.catvod.spider.merge.p000a.a.a(bArr3, bArr4)).trim();
                        if (strTrim3.isEmpty()) {
                            byte[] bArr5 = new byte[i4];
                            // fill-array-data instruction
                            bArr5[0] = -34;
                            bArr5[1] = 105;
                            bArr5[2] = -102;
                            bArr5[3] = 60;
                            bArr5[4] = -33;
                            bArr5[5] = 65;
                            bArr5[6] = 42;
                            bArr5[7] = 119;
                            bArr5[8] = -64;
                            bArr5[9] = 99;
                            bArr5[10] = -108;
                            byte[] bArr6 = new byte[i3];
                            // fill-array-data instruction
                            bArr6[0] = -82;
                            bArr6[1] = 5;
                            bArr6[2] = -5;
                            bArr6[3] = 69;
                            bArr6[4] = -70;
                            bArr6[5] = 51;
                            bArr6[6] = 117;
                            bArr6[7] = 30;
                            org.json.JSONObject jSONObject8 = jSONObject6.getJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr5, bArr6));
                            byte[] bArr7 = new byte[i5];
                            // fill-array-data instruction
                            bArr7[0] = 39;
                            bArr7[1] = 71;
                            bArr7[2] = 14;
                            bArr7[3] = 36;
                            byte[] bArr8 = new byte[i3];
                            // fill-array-data instruction
                            bArr8[0] = 84;
                            bArr8[1] = 47;
                            bArr8[2] = 97;
                            bArr8[3] = 83;
                            bArr8[4] = 69;
                            bArr8[5] = 82;
                            bArr8[6] = -95;
                            bArr8[7] = -84;
                            strTrim3 = jSONObject8.optString(com.github.catvod.spider.merge.p000a.a.a(bArr7, bArr8)).trim();
                        }
                        arrayList2.add(strTrim3);
                        byte[] bArr9 = new byte[i3];
                        // fill-array-data instruction
                        bArr9[0] = 17;
                        bArr9[1] = -101;
                        bArr9[2] = 51;
                        bArr9[3] = -81;
                        bArr9[4] = -107;
                        bArr9[5] = 81;
                        bArr9[6] = 107;
                        bArr9[7] = 54;
                        arrayList.add(jSONObject6.getString(com.github.catvod.spider.merge.p000a.a.a(new byte[]{100, -23, 95}, bArr9)));
                        try {
                            java.util.ArrayList<java.lang.String> arrayList4 = new java.util.ArrayList();
                            byte[] bArr10 = new byte[i4];
                            bArr10[0] = -126;
                            bArr10[1] = -99;
                            bArr10[2] = -99;
                            bArr10[3] = -73;
                            bArr10[i5] = 31;
                            bArr10[5] = 118;
                            bArr10[6] = 16;
                            bArr10[c3] = -69;
                            bArr10[i3] = -100;
                            bArr10[c2] = -105;
                            bArr10[10] = -109;
                            byte[] bArr11 = new byte[i3];
                            bArr11[0] = -14;
                            bArr11[1] = -15;
                            bArr11[2] = -4;
                            bArr11[3] = -50;
                            bArr11[i5] = 122;
                            bArr11[5] = i5;
                            bArr11[6] = 79;
                            bArr11[c3] = -46;
                            org.json.JSONObject jSONObject9 = jSONObject6.getJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr10, bArr11));
                            byte[] bArr12 = new byte[5];
                            bArr12[0] = -4;
                            bArr12[1] = -110;
                            bArr12[2] = -35;
                            bArr12[3] = -4;
                            bArr12[i5] = -16;
                            byte[] bArr13 = new byte[i3];
                            bArr13[0] = -116;
                            bArr13[1] = -13;
                            bArr13[2] = -81;
                            bArr13[3] = -113;
                            bArr13[i5] = -107;
                            bArr13[5] = 11;
                            bArr13[6] = -53;
                            bArr13[7] = -115;
                            byte[] bArr14 = new byte[i3];
                            bArr14[0] = 23;
                            bArr14[1] = 33;
                            bArr14[2] = 55;
                            bArr14[3] = 105;
                            bArr14[4] = 3;
                            bArr14[5] = 5;
                            bArr14[6] = -34;
                            bArr14[7] = 20;
                            java.lang.String[] strArrSplit = jSONObject9.optString(com.github.catvod.spider.merge.p000a.a.a(bArr12, bArr13)).split(com.github.catvod.spider.merge.p000a.a.a(new byte[]{59}, bArr14));
                            byte[] bArr15 = new byte[11];
                            bArr15[0] = 33;
                            bArr15[1] = 109;
                            bArr15[2] = 76;
                            bArr15[3] = 99;
                            bArr15[4] = 66;
                            bArr15[5] = 77;
                            bArr15[6] = -92;
                            bArr15[7] = 53;
                            bArr15[i3] = 63;
                            bArr15[9] = 103;
                            bArr15[10] = 66;
                            byte[] bArr16 = new byte[i3];
                            bArr16[0] = 81;
                            bArr16[1] = 1;
                            bArr16[2] = 45;
                            bArr16[3] = 26;
                            bArr16[4] = 39;
                            bArr16[5] = 63;
                            bArr16[6] = -5;
                            bArr16[7] = 92;
                            java.lang.String[] strArrSplit2 = jSONObject6.getJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr15, bArr16)).optString("parse2").split(",");
                            arrayList4.addAll(java.util.Arrays.asList(strArrSplit));
                            arrayList4.addAll(java.util.Arrays.asList(strArrSplit2));
                            java.util.ArrayList<java.lang.String> arrayList5 = appYsV2.a.get(strTrim3);
                            if (arrayList5 == null) {
                                arrayList5 = new java.util.ArrayList<>();
                                appYsV2.a.put(strTrim3, arrayList5);
                            }
                            for (java.lang.String string : arrayList4) {
                                if (string.contains("http")) {
                                    java.util.regex.Matcher matcher = d.matcher(string);
                                    if (matcher.find()) {
                                        string = matcher.group(0);
                                    }
                                } else if (string.contains("//")) {
                                    java.util.regex.Matcher matcher2 = d.matcher(string);
                                    if (matcher2.find()) {
                                        sb = new java.lang.StringBuilder();
                                        sb.append("http:");
                                        strGroup = matcher2.group(0);
                                        sb.append(strGroup);
                                        string = sb.toString();
                                    }
                                } else {
                                    java.util.regex.Matcher matcher3 = e.matcher(str);
                                    if (matcher3.find()) {
                                        java.util.regex.Matcher matcher4 = d.matcher(str);
                                        if (matcher4.find()) {
                                            sb = new java.lang.StringBuilder();
                                            sb.append(matcher3.group(0));
                                            strGroup = matcher4.group(0);
                                            sb.append(strGroup);
                                            string = sb.toString();
                                        }
                                    }
                                }
                                java.lang.String strTrim4 = string.replace("..", ".").trim();
                                if (!strTrim4.isEmpty() && !arrayList5.contains(strTrim4)) {
                                    arrayList5.add(strTrim4);
                                }
                            }
                        } catch (java.lang.Exception e2) {
                            com.github.catvod.crawler.SpiderDebug.log(e2);
                        }
                        i7++;
                        i3 = 8;
                        i5 = 4;
                        i4 = 11;
                        c2 = '\t';
                        c3 = 7;
                    }
                } else {
                    if (c.matcher(str).find()) {
                        jSONObject2.put("vod_id", jSONObject.optString("vod_id", str2));
                        com.github.catvod.spider.merge.p001b.x.d(new byte[]{54, 44, -92, -41, -108}, new byte[]{66, 69, -48, -69, -15, 18, -48, -95}, jSONObject, jSONObject2, "vod_name");
                        com.github.catvod.spider.merge.p001b.x.d(new byte[]{77, -68, -22, -121, -119, -93, 27}, new byte[]{36, -47, -115, -40, -4, -47, 119, 47}, jSONObject, jSONObject2, "vod_pic");
                        jSONObject2.put("type_name", appYsV2.j(jSONObject.optJSONArray("type")));
                        com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{105, -55, -49, 63, -2, -74, 16}, new byte[]{25, -68, -83, 75, -105, -37, 117, 101}, jSONObject, jSONObject2, "vod_year");
                        jSONObject2.put("vod_area", appYsV2.j(jSONObject.optJSONArray("area")));
                        com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{16, 62, -75, 92, 96}, new byte[]{100, 76, -64, 50, 11, 43, -99, -123}, jSONObject, jSONObject2, "vod_remarks");
                        jSONObject2.put("vod_actor", appYsV2.j(jSONObject.optJSONArray("actor")));
                        jSONObject2.put("vod_director", appYsV2.j(jSONObject.optJSONArray("director")));
                        com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{86, 110, 70, 115, 33}, new byte[]{63, 0, 50, 1, 78, 11, -46, -79}, jSONObject, jSONObject2, "vod_content");
                        org.json.JSONObject jSONObject10 = jSONObject.getJSONObject("videolist");
                        java.util.Iterator<java.lang.String> itKeys = jSONObject10.keys();
                        while (itKeys.hasNext()) {
                            java.lang.String next = itKeys.next();
                            java.util.ArrayList<java.lang.String> arrayList6 = appYsV2.a.get(next);
                            if (arrayList6 == null) {
                                arrayList6 = new java.util.ArrayList<>();
                                appYsV2.a.put(next, arrayList6);
                            }
                            org.json.JSONArray jSONArray3 = jSONObject10.getJSONArray(next);
                            java.util.ArrayList arrayList7 = new java.util.ArrayList();
                            int i8 = 0;
                            while (i8 < jSONArray3.length()) {
                                org.json.JSONObject jSONObject11 = jSONArray3.getJSONObject(i8);
                                java.lang.String string2 = jSONObject11.getString("url");
                                if (string2.contains("url=")) {
                                    int iIndexOf = string2.indexOf("url=") + 4;
                                    java.lang.String strTrim5 = string2.substring(0, iIndexOf).trim();
                                    if (!strTrim5.isEmpty() && !arrayList6.contains(strTrim5)) {
                                        arrayList6.add(strTrim5);
                                    }
                                    str3 = jSONObject11.getString("title") + "$" + string2.substring(iIndexOf).trim();
                                } else {
                                    str3 = jSONObject11.getString("title") + "$" + string2;
                                }
                                arrayList7.add(str3);
                                i8++;
                                jSONObject10 = jSONObject10;
                            }
                            arrayList2.add(next);
                            arrayList.add(android.text.TextUtils.join("#", arrayList7));
                            appYsV2 = this;
                            jSONObject10 = jSONObject10;
                        }
                    }
                    i = 8;
                    i2 = 13;
                }
                byte[] bArr17 = new byte[i2];
                // fill-array-data instruction
                bArr17[0] = 110;
                bArr17[1] = -74;
                bArr17[2] = 122;
                bArr17[3] = -27;
                bArr17[4] = 32;
                bArr17[5] = -43;
                bArr17[6] = 102;
                bArr17[7] = -92;
                bArr17[8] = 71;
                bArr17[9] = -65;
                bArr17[10] = 108;
                bArr17[11] = -43;
                bArr17[12] = 61;
                byte[] bArr18 = new byte[i];
                // fill-array-data instruction
                bArr18[0] = 24;
                bArr18[1] = -39;
                bArr18[2] = 30;
                bArr18[3] = -70;
                bArr18[4] = 80;
                bArr18[5] = -71;
                bArr18[6] = 7;
                bArr18[7] = -35;
                byte[] bArr19 = new byte[i];
                // fill-array-data instruction
                bArr19[0] = -49;
                bArr19[1] = -36;
                bArr19[2] = -92;
                bArr19[3] = -104;
                bArr19[4] = 50;
                bArr19[5] = -109;
                bArr19[6] = 6;
                bArr19[7] = 109;
                jSONObject2.put(com.github.catvod.spider.merge.p000a.a.a(bArr17, bArr18), android.text.TextUtils.join(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-21, -8, -128}, bArr19), arrayList2));
                byte[] bArr20 = new byte[i];
                // fill-array-data instruction
                bArr20[0] = 35;
                bArr20[1] = 96;
                bArr20[2] = -49;
                bArr20[3] = -34;
                bArr20[4] = -49;
                bArr20[5] = 82;
                bArr20[6] = -3;
                bArr20[7] = 35;
                byte[] bArr21 = new byte[i];
                // fill-array-data instruction
                bArr21[0] = 97;
                bArr21[1] = 90;
                bArr21[2] = -45;
                bArr21[3] = -72;
                bArr21[4] = 45;
                bArr21[5] = -31;
                bArr21[6] = 69;
                bArr21[7] = 64;
                jSONObject2.put(com.github.catvod.spider.merge.p000a.a.a(new byte[]{85, 15, -85, -127, -65, 62, -100, 90, 124, 21, -67, -78}, bArr20), android.text.TextUtils.join(com.github.catvod.spider.merge.p000a.a.a(new byte[]{69, 126, -9}, bArr21), arrayList));
            }
            org.json.JSONObject jSONObject12 = jSONObject.getJSONObject("data").getJSONObject("vod_info");
            jSONObject2.put("vod_id", jSONObject12.optString("vod_id", str2));
            com.github.catvod.spider.merge.p001b.x.d(new byte[]{33, -43, -109, 27, 109, -76, 102, -50}, new byte[]{87, -70, -9, 68, 3, -43, 11, -85}, jSONObject12, jSONObject2, "vod_name");
            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-104, 122, -116, 97, -10, -42, 54}, new byte[]{-18, 21, -24, 62, -122, -65, 85, 99}, jSONObject12, jSONObject2, "vod_pic");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-2, 37, -78, -97, -8, -5, 113, 115, -5}, new byte[]{-120, 74, -42, -64, -101, -105, 16, 0}, jSONObject12, jSONObject2, "type_name");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-87, -127, -89, -84, -45, -73, 36, 29}, new byte[]{-33, -18, -61, -13, -86, -46, 69, 111}, jSONObject12, jSONObject2, "vod_year");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-75, -47, -27, -65, 34, -125, -7, 116}, new byte[]{-61, -66, -127, -32, 67, -15, -100, 21}, jSONObject12, jSONObject2, "vod_area");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{122, 59, -116, 127, -66, 48, 116, 66, 126, 63, -101}, new byte[]{12, 84, -24, 32, -52, 85, 25, 35}, jSONObject12, jSONObject2, "vod_remarks");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{-105, -41, 37, -82, -59, -83, -29, 91, -109}, new byte[]{-31, -72, 65, -15, -92, -50, -105, 52}, jSONObject12, jSONObject2, "vod_actor");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{14, 118, 14, -122, 44, 82, 95, -26, 27, 109, 5, -85}, new byte[]{120, 25, 106, -39, 72, 59, 45, -125}, jSONObject12, jSONObject2, "vod_director");
            com.github.catvod.spider.merge.p012n.C0112d.b(new byte[]{23, 12, 98, 31, -33, -128, -104, -53, 4, 13, 114}, new byte[]{97, 99, 6, 64, -68, -17, -10, -65}, jSONObject12, jSONObject2, "vod_content");
            org.json.JSONArray jSONArray4 = jSONObject12.getJSONArray("vod_url_with_player");
            for (int i9 = 0; i9 < jSONArray4.length(); i9++) {
                org.json.JSONObject jSONObject13 = jSONArray4.getJSONObject(i9);
                java.lang.String strTrim6 = jSONObject13.optString("code").trim();
                if (strTrim6.isEmpty()) {
                    strTrim6 = jSONObject13.getString("name").trim();
                }
                arrayList2.add(strTrim6);
                arrayList.add(jSONObject13.getString("url"));
                java.lang.String strTrim7 = jSONObject13.optString("parse_api").trim();
                java.util.ArrayList<java.lang.String> arrayList8 = appYsV2.a.get(strTrim6);
                if (arrayList8 == null) {
                    arrayList8 = new java.util.ArrayList<>();
                    appYsV2.a.put(strTrim6, arrayList8);
                }
                if (!strTrim7.isEmpty() && !arrayList8.contains(strTrim7)) {
                    arrayList8.add(strTrim7);
                }
            }
        }
        i2 = 13;
        i = 8;
        byte[] bArr110 = new byte[i2];
        // fill-array-data instruction
        bArr110[0] = 110;
        bArr110[1] = -74;
        bArr110[2] = 122;
        bArr110[3] = -27;
        bArr110[4] = 32;
        bArr110[5] = -43;
        bArr110[6] = 102;
        bArr110[7] = -92;
        bArr110[8] = 71;
        bArr110[9] = -65;
        bArr110[10] = 108;
        bArr110[11] = -43;
        bArr110[12] = 61;
        byte[] bArr111 = new byte[i];
        // fill-array-data instruction
        bArr111[0] = 24;
        bArr111[1] = -39;
        bArr111[2] = 30;
        bArr111[3] = -70;
        bArr111[4] = 80;
        bArr111[5] = -71;
        bArr111[6] = 7;
        bArr111[7] = -35;
        byte[] bArr112 = new byte[i];
        // fill-array-data instruction
        bArr112[0] = -49;
        bArr112[1] = -36;
        bArr112[2] = -92;
        bArr112[3] = -104;
        bArr112[4] = 50;
        bArr112[5] = -109;
        bArr112[6] = 6;
        bArr112[7] = 109;
        jSONObject2.put(com.github.catvod.spider.merge.p000a.a.a(bArr110, bArr111), android.text.TextUtils.join(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-21, -8, -128}, bArr112), arrayList2));
        byte[] bArr22 = new byte[i];
        // fill-array-data instruction
        bArr22[0] = 35;
        bArr22[1] = 96;
        bArr22[2] = -49;
        bArr22[3] = -34;
        bArr22[4] = -49;
        bArr22[5] = 82;
        bArr22[6] = -3;
        bArr22[7] = 35;
        byte[] bArr23 = new byte[i];
        // fill-array-data instruction
        bArr23[0] = 97;
        bArr23[1] = 90;
        bArr23[2] = -45;
        bArr23[3] = -72;
        bArr23[4] = 45;
        bArr23[5] = -31;
        bArr23[6] = 69;
        bArr23[7] = 64;
        jSONObject2.put(com.github.catvod.spider.merge.p000a.a.a(new byte[]{85, 15, -85, -127, -65, 62, -100, 90, 124, 21, -67, -78}, bArr22), android.text.TextUtils.join(com.github.catvod.spider.merge.p000a.a.a(new byte[]{69, 126, -9}, bArr23), arrayList));
    }

    private java.lang.String c() {
        java.lang.String[] strArr = this.b;
        return (strArr == null || strArr.length < 1) ? "" : strArr[0].trim();
    }

    public static org.json.JSONObject fixJsonVodHeader(org.json.JSONObject jSONObject, java.lang.String str, java.lang.String str2) throws org.json.JSONException {
        java.lang.String strA;
        java.lang.String strA2;
        if (jSONObject == null) {
            jSONObject = new org.json.JSONObject();
        }
        boolean zContains = str.contains("www.mgtv.com");
        java.lang.String strD = com.github.catvod.spider.merge.rfM.d("65");
        if (zContains) {
            jSONObject.put("Referer", strD);
            strA = "User-Agent";
            strA2 = " Mozilla/5.0";
        } else {
            if (!str2.contains("titan.mgtv")) {
                if (str.contains("bilibili")) {
                    jSONObject.put("Referer", " https://www.bilibili.com/");
                    strA = "User-Agent";
                    strA2 = " Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36";
                }
                return jSONObject;
            }
            jSONObject.put("Referer", strD);
            strA = "User-Agent";
            strA2 = " Mozilla/5.0";
        }
        jSONObject.put(strA, strA2);
        return jSONObject;
    }

    private java.util.HashMap<java.lang.String, java.lang.String> h(java.lang.String str) {
        java.lang.String strA;
        java.util.HashMap<java.lang.String, java.lang.String> map = new java.util.HashMap<>();
        java.lang.String strA2 = "User-Agent";
        if (str.contains("vod.9e03.com")) {
            strA = "Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/103.0.0.0 Mobile Safari/537.36";
        } else if (str.contains("api.php/app") || str.contains("xgapp") || str.contains("freekan")) {
            strA = "Dart/2.14 (dart:io)";
        } else if (str.contains("zsb") || str.contains("fkxs") || str.contains("xays") || str.contains("xcys") || str.contains("szys") || str.contains("dxys") || str.contains("ytys") || str.contains("qnys")) {
            strA = "Dart/2.15 (dart:io)";
        } else {
            strA = str.contains(".vod") ? "okhttp/4.1.0" : "Dalvik/2.1.0";
        }
        map.put(strA2, strA);
        return map;
    }

    private java.lang.String i(java.lang.String str, java.lang.String str2) {
        if (str.contains(".vod")) {
            if (str.contains("iopenyun.com")) {
                java.lang.StringBuilder sbB = com.github.catvod.spider.merge.p001b.r.b(str);
                com.github.catvod.spider.merge.p001b.t.a(new byte[]{72, 43, 35, 72, 26, -40, -24, -65, 90}, new byte[]{103, 71, 74, 59, 110, -25, -97, -37}, sbB, str2);
                return com.github.catvod.spider.merge.p001b.r.a(new byte[]{70, 42, 0, 96, 102, -69}, new byte[]{96, 90, 97, 7, 3, -122, 33, 120}, sbB);
            }
            java.lang.StringBuilder sbB2 = com.github.catvod.spider.merge.p001b.r.b(str);
            com.github.catvod.spider.merge.p001b.t.a(new byte[]{58, 16, -12, -9}, new byte[]{5, 103, -112, -54, -73, 114, 57, 33}, sbB2, str2);
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{63, -117, 4, -107, -6, 37}, new byte[]{25, -5, 101, -14, -97, 24, -82, 16}, sbB2);
        }
        if (str.contains("api.php/app") || str.contains("xgapp")) {
            java.lang.StringBuilder sbB3 = com.github.catvod.spider.merge.p001b.r.b(str);
            com.github.catvod.spider.merge.p001b.t.a(new byte[]{68, -99, -92, 77, 6, 64, -53, -40, 82, -128, -79, 2}, new byte[]{55, -8, -59, 63, 101, 40, -12, -84}, sbB3, str2);
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{70, 12, -13, 106}, new byte[]{96, 124, -108, 87, 31, 100, 104, -106}, sbB3);
        }
        if (!c.matcher(str).find()) {
            return "";
        }
        if (str.contains("esellauto") || str.contains("1.14.63.101") || str.contains("zjys") || str.contains("dcd") || str.contains("lxue") || str.contains("weetai.cn") || str.contains("haokanju1") || str.contains("fit:8") || str.contains("zjj.life") || str.contains("love9989") || str.contains("8d8q") || str.contains("lk.pxun") || str.contains("hgyx") || str.contains("521x5") || str.contains("lxyyy") || str.contains("0818tv") || str.contains("diyoui") || str.contains("diliktv") || str.contains("ppzhu") || str.contains("aitesucai") || str.contains("zz.ci") || str.contains("chxjon") || str.contains("watchmi") || str.contains("vipbp") || str.contains("bhtv") || str.contains("xfykl")) {
            java.lang.StringBuilder sbB4 = com.github.catvod.spider.merge.p001b.r.b(str);
            com.github.catvod.spider.merge.p001b.t.a(new byte[]{-27, 101, -82, 124, 96, -11, -84, 79, -4, 115, -87, 124}, new byte[]{-38, 4, -51, 65, 12, -100, -33, 59}, sbB4, str2);
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{28, 57, -94, -107, -56, -77}, new byte[]{58, 73, -61, -14, -83, -114, 97, 42}, sbB4);
        }
        java.lang.StringBuilder sbB5 = com.github.catvod.spider.merge.p001b.r.b(str);
        com.github.catvod.spider.merge.p001b.t.a(new byte[]{38, 59, -72, -57, -44, 33, 88, -103, 63, 32, -74, -57}, new byte[]{25, 90, -37, -6, -72, 72, 43, -19}, sbB5, str2);
        return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-19, 97, -44, -15, 113, 3}, new byte[]{-53, 17, -75, -106, 20, 62, 37, -98}, sbB5);
    }

    private java.lang.String j(org.json.JSONArray jSONArray) {
        try {
            java.util.ArrayList arrayList = new java.util.ArrayList();
            for (int i = 0; i < jSONArray.length(); i++) {
                arrayList.add(jSONArray.getString(i));
            }
            return android.text.TextUtils.join(",", arrayList);
        } catch (org.json.JSONException unused) {
            return "";
        }
    }

    /* JADX WARN: Code duplicated, block: B:40:0x0175  */
    /* JADX WARN: Code duplicated, block: B:41:0x0184  */
    /* JADX WARN: Code duplicated, block: B:43:0x0198  */
    /* JADX WARN: Code duplicated, block: B:45:0x01ab  */
    /* JADX WARN: Code duplicated, block: B:48:0x01bc  */
    /* JADX WARN: Code duplicated, block: B:51:0x01f0  */
    /* JADX WARN: Code duplicated, block: B:52:0x01ff  */
    /* JADX WARN: Code duplicated, block: B:54:0x0213  */
    /* JADX WARN: Code duplicated, block: B:58:0x022f  */
    /* JADX WARN: Instruction removed from duplicated block: B:48:0x01bc, please report this as an issue */
    /* JADX WARN: Instruction removed from duplicated block: B:58:0x022f, please report this as an issue */
    public static org.json.JSONObject jsonParse(java.lang.String str, java.lang.String str2) throws org.json.JSONException {
        java.lang.String strA;
        java.lang.String strOptString;
        java.lang.String strOptString2;
        java.lang.String strA2;
        int length;
        java.lang.String strD;
        java.lang.String strA3;
        org.json.JSONObject jSONObject = new org.json.JSONObject(str2);
        if (jSONObject.has("data") && (jSONObject.get("data") instanceof org.json.JSONObject) && !jSONObject.has("url")) {
            jSONObject = jSONObject.getJSONObject("data");
        }
        java.lang.String string = jSONObject.getString("url");
        if (string.startsWith("//")) {
            string = com.github.catvod.spider.merge.p001b.s.c(new byte[]{104, -8, -99, 95, 84, -41}, new byte[]{0, -116, -23, 47, 39, -19, -98, -35}, new java.lang.StringBuilder(), string);
        }
        if (!string.trim().startsWith("http")) {
            return null;
        }
        if ((string.equals(str) && (com.github.catvod.spider.merge.p014p.e0.o(string) || !com.github.catvod.spider.merge.p014p.e0.n(string))) || com.github.catvod.spider.merge.p014p.e0.k(string)) {
            return null;
        }
        org.json.JSONObject jSONObject2 = new org.json.JSONObject();
        if (jSONObject.has("header")) {
            strA = "header";
        } else if (jSONObject.has("Header")) {
            strA = "Header";
        } else {
            if (!jSONObject.has("headers")) {
                if (jSONObject.has("Headers")) {
                    strA = "Headers";
                }
                strOptString = "";
                if (jSONObject.has("user-agent")) {
                    if (jSONObject.has("User-Agent")) {
                        strA2 = "User-Agent";
                    } else {
                        strOptString2 = "";
                    }
                    length = strOptString2.trim().length();
                    strD = com.github.catvod.spider.merge.rfM.d("65");
                    if (length > 0) {
                        jSONObject2.put("User-Agent", strD + strOptString2);
                    }
                    if (jSONObject.has("referer")) {
                        if (jSONObject.has("Referer")) {
                            strA3 = "Referer";
                        }
                        if (strOptString.trim().length() > 0) {
                            jSONObject2.put("Referer", strD + strOptString);
                        }
                        org.json.JSONObject jSONObjectFixJsonVodHeader = fixJsonVodHeader(jSONObject2, str, string);
                        org.json.JSONObject jSONObject3 = new org.json.JSONObject();
                        jSONObject3.put("header", jSONObjectFixJsonVodHeader);
                        jSONObject3.put("url", string);
                        jSONObject3.put("parse", "0");
                        return jSONObject3;
                    }
                    strA3 = "referer";
                    strOptString = jSONObject.optString(strA3, "");
                    if (strOptString.trim().length() > 0) {
                        jSONObject2.put("Referer", strD + strOptString);
                    }
                    org.json.JSONObject jSONObjectFixJsonVodHeader2 = fixJsonVodHeader(jSONObject2, str, string);
                    org.json.JSONObject jSONObject4 = new org.json.JSONObject();
                    jSONObject4.put("header", jSONObjectFixJsonVodHeader2);
                    jSONObject4.put("url", string);
                    jSONObject4.put("parse", "0");
                    return jSONObject4;
                }
                strA2 = "user-agent";
                strOptString2 = jSONObject.optString(strA2, "");
                length = strOptString2.trim().length();
                strD = com.github.catvod.spider.merge.rfM.d("65");
                if (length > 0) {
                    jSONObject2.put("User-Agent", strD + strOptString2);
                }
                if (jSONObject.has("referer")) {
                    if (jSONObject.has("Referer")) {
                        strA3 = "Referer";
                    }
                    if (strOptString.trim().length() > 0) {
                        jSONObject2.put("Referer", strD + strOptString);
                    }
                    org.json.JSONObject jSONObjectFixJsonVodHeader3 = fixJsonVodHeader(jSONObject2, str, string);
                    org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                    jSONObject5.put("header", jSONObjectFixJsonVodHeader3);
                    jSONObject5.put("url", string);
                    jSONObject5.put("parse", "0");
                    return jSONObject5;
                }
                strA3 = "referer";
                strOptString = jSONObject.optString(strA3, "");
                if (strOptString.trim().length() > 0) {
                    jSONObject2.put("Referer", strD + strOptString);
                }
                org.json.JSONObject jSONObjectFixJsonVodHeader4 = fixJsonVodHeader(jSONObject2, str, string);
                org.json.JSONObject jSONObject6 = new org.json.JSONObject();
                jSONObject6.put("header", jSONObjectFixJsonVodHeader4);
                jSONObject6.put("url", string);
                jSONObject6.put("parse", "0");
                return jSONObject6;
            }
            strA = "headers";
        }
        jSONObject2 = jSONObject.optJSONObject(strA);
        strOptString = "";
        if (jSONObject.has("user-agent")) {
            if (jSONObject.has("User-Agent")) {
                strA2 = "User-Agent";
            } else {
                strOptString2 = "";
            }
            length = strOptString2.trim().length();
            strD = com.github.catvod.spider.merge.rfM.d("65");
            if (length > 0) {
                jSONObject2.put("User-Agent", strD + strOptString2);
            }
            if (jSONObject.has("referer")) {
                if (jSONObject.has("Referer")) {
                    strA3 = "Referer";
                }
                if (strOptString.trim().length() > 0) {
                    jSONObject2.put("Referer", strD + strOptString);
                }
                org.json.JSONObject jSONObjectFixJsonVodHeader5 = fixJsonVodHeader(jSONObject2, str, string);
                org.json.JSONObject jSONObject7 = new org.json.JSONObject();
                jSONObject7.put("header", jSONObjectFixJsonVodHeader5);
                jSONObject7.put("url", string);
                jSONObject7.put("parse", "0");
                return jSONObject7;
            }
            strA3 = "referer";
            strOptString = jSONObject.optString(strA3, "");
            if (strOptString.trim().length() > 0) {
                jSONObject2.put("Referer", strD + strOptString);
            }
            org.json.JSONObject jSONObjectFixJsonVodHeader6 = fixJsonVodHeader(jSONObject2, str, string);
            org.json.JSONObject jSONObject8 = new org.json.JSONObject();
            jSONObject8.put("header", jSONObjectFixJsonVodHeader6);
            jSONObject8.put("url", string);
            jSONObject8.put("parse", "0");
            return jSONObject8;
        }
        strA2 = "user-agent";
        strOptString2 = jSONObject.optString(strA2, "");
        length = strOptString2.trim().length();
        strD = com.github.catvod.spider.merge.rfM.d("65");
        if (length > 0) {
            jSONObject2.put("User-Agent", strD + strOptString2);
        }
        if (jSONObject.has("referer")) {
            if (jSONObject.has("Referer")) {
                strA3 = "Referer";
            }
            if (strOptString.trim().length() > 0) {
                jSONObject2.put("Referer", strD + strOptString);
            }
            org.json.JSONObject jSONObjectFixJsonVodHeader7 = fixJsonVodHeader(jSONObject2, str, string);
            org.json.JSONObject jSONObject9 = new org.json.JSONObject();
            jSONObject9.put("header", jSONObjectFixJsonVodHeader7);
            jSONObject9.put("url", string);
            jSONObject9.put("parse", "0");
            return jSONObject9;
        }
        strA3 = "referer";
        strOptString = jSONObject.optString(strA3, "");
        if (strOptString.trim().length() > 0) {
            jSONObject2.put("Referer", strD + strOptString);
        }
        org.json.JSONObject jSONObjectFixJsonVodHeader8 = fixJsonVodHeader(jSONObject2, str, string);
        org.json.JSONObject jSONObject10 = new org.json.JSONObject();
        jSONObject10.put("header", jSONObjectFixJsonVodHeader8);
        jSONObject10.put("url", string);
        jSONObject10.put("parse", "0");
        return jSONObject10;
    }

    /* JADX WARN: Code duplicated, block: B:69:0x070e  */
    /* JADX WARN: Code duplicated, block: B:71:0x0722  */
    /* JADX WARN: Code duplicated, block: B:78:0x07a7  */
    /* JADX WARN: Code duplicated, block: B:80:0x07bb  */
    /* JADX WARN: Code duplicated, block: B:85:0x07e5 A[LOOP:0: B:85:0x07e5->B:91:0x08fa, LOOP_START, PHI: r5 r10
      0x07e5: PHI (r5v12 int A[IMMUTABLE_TYPE]) = (r5v10 int), (r5v22 int) binds: [B:84:0x07e3, B:91:0x08fa] A[DONT_GENERATE, DONT_INLINE]
      0x07e5: PHI (r10v8 int) = (r10v7 int), (r10v9 int) binds: [B:84:0x07e3, B:91:0x08fa] A[DONT_GENERATE, DONT_INLINE]] */
    /* JADX WARN: Code duplicated, block: B:87:0x07eb  */
    /* JADX WARN: Code duplicated, block: B:89:0x0803  */
    /* JADX WARN: Code duplicated, block: B:90:0x087f  */
    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) throws org.json.JSONException {
        int i;
        org.json.JSONArray jSONArray;
        org.json.JSONArray jSONArray2;
        java.lang.String strA;
        org.json.JSONObject jSONObject;
        byte[] bArr;
        org.json.JSONObject jSONObject2;
        java.lang.String strA2;
        java.lang.String strC = c();
        java.lang.String str3 = "";
        java.lang.String strReplace = (d(strC) + str + e(strC)).replace("#PN#", str2).replace("筛选class", (map == null || !map.containsKey("class")) ? "" : map.get("class")).replace("筛选area", (map == null || !map.containsKey("area")) ? "" : map.get("area")).replace("筛选lang", (map == null || !map.containsKey("lang")) ? "" : map.get("lang")).replace("筛选year", (map == null || !map.containsKey("year")) ? "" : map.get("year"));
        int i2 = 6;
        java.lang.String strA3 = "排序";
        if (map != null && map.containsKey("排序")) {
            str3 = map.get("排序");
        }
        java.lang.String strReplace2 = strReplace.replace(strA3, str3);
        com.github.catvod.crawler.SpiderDebug.log(strReplace2);
        org.json.JSONObject jSONObject3 = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(strReplace2, h(strReplace2)));
        int i3 = 0;
        try {
            if (!jSONObject3.has("totalpage") || !(jSONObject3.get("totalpage") instanceof java.lang.Integer)) {
                if (jSONObject3.has("pagecount") && (jSONObject3.get("pagecount") instanceof java.lang.Integer)) {
                    strA2 = "pagecount";
                } else if (jSONObject3.has("data") && (jSONObject3.get("data") instanceof org.json.JSONObject) && jSONObject3.getJSONObject("data").has("total") && (jSONObject3.getJSONObject("data").get("total") instanceof java.lang.Integer) && jSONObject3.getJSONObject("data").has("limit") && (jSONObject3.getJSONObject("data").get("limit") instanceof java.lang.Integer)) {
                    int i4 = jSONObject3.getJSONObject("data").getInt("limit");
                    int i5 = jSONObject3.getJSONObject("data").getInt("total");
                    i = i5 % i4 == 0 ? i5 / i4 : (i5 / i4) + 1;
                } else {
                    i = Integer.MAX_VALUE;
                }
                jSONArray = null;
                jSONArray2 = new org.json.JSONArray();
                if (!jSONObject3.has("list") && (jSONObject3.get("list") instanceof org.json.JSONArray)) {
                    strA = "list";
                } else {
                    if (jSONObject3.has("data") || !(jSONObject3.get("data") instanceof org.json.JSONObject) || !jSONObject3.getJSONObject("data").has("list") || !(jSONObject3.getJSONObject("data").get("list") instanceof org.json.JSONArray)) {
                        if (jSONObject3.has("data") && (jSONObject3.get("data") instanceof org.json.JSONArray)) {
                            strA = "data";
                        }
                        if (jSONArray != null) {
                            while (i3 < jSONArray.length()) {
                                jSONObject = jSONArray.getJSONObject(i3);
                                bArr = new byte[i2];
                                // fill-array-data instruction
                                bArr[0] = 51;
                                bArr[1] = 98;
                                bArr[2] = -121;
                                bArr[3] = -61;
                                bArr[4] = -35;
                                bArr[5] = 38;
                                if (jSONObject.has(com.github.catvod.spider.merge.p000a.a.a(bArr, new byte[]{69, 13, -29, -100, -76, 66, -73, -77}))) {
                                    jSONObject2 = new org.json.JSONObject();
                                    byte[] bArr2 = new byte[i2];
                                    // fill-array-data instruction
                                    bArr2[0] = -119;
                                    bArr2[1] = 87;
                                    bArr2[2] = -105;
                                    bArr2[3] = -40;
                                    bArr2[4] = 69;
                                    bArr2[5] = -85;
                                    byte[] bArr3 = new byte[i2];
                                    // fill-array-data instruction
                                    bArr3[0] = 48;
                                    bArr3[1] = -41;
                                    bArr3[2] = -49;
                                    bArr3[3] = -1;
                                    bArr3[4] = 86;
                                    bArr3[5] = -90;
                                    com.github.catvod.spider.merge.p001b.x.d(bArr3, new byte[]{70, -72, -85, -96, 63, -62, 81, 13}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr2, new byte[]{-1, 56, -13, -121, 44, -49, -110, -128}));
                                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{42, 5, 118, 87, -56, -96, -3, -41}, new byte[]{92, 106, 18, 8, -90, -63, -112, -78}, jSONObject, jSONObject2, "vod_name");
                                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-40, 77, 81, 25, 80, -53, 72}, new byte[]{-82, 34, 53, 70, 32, -94, 43, 107}, jSONObject, jSONObject2, "vod_pic");
                                    jSONObject2.put("vod_remarks", jSONObject.getString("vod_remarks"));
                                } else {
                                    jSONObject2 = new org.json.JSONObject();
                                    byte[] bArr4 = new byte[i2];
                                    // fill-array-data instruction
                                    bArr4[0] = -32;
                                    bArr4[1] = 87;
                                    bArr4[2] = -108;
                                    bArr4[3] = -9;
                                    bArr4[4] = 113;
                                    bArr4[5] = 66;
                                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{111, -57, 94, -29, -31, -49, -35, 94}, new byte[]{1, -94, 38, -105, -115, -90, -77, 53}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr4, new byte[]{-106, 56, -16, -88, 24, 38, -86, -7}));
                                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{33, 31, 47, 99, -30}, new byte[]{85, 118, 91, 15, -121, -78, 38, 29}, jSONObject, jSONObject2, "vod_name");
                                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-103, -62, 112}, new byte[]{-23, -85, 19, 52, -74, -116, 20, 127}, jSONObject, jSONObject2, "vod_pic");
                                    jSONObject2.put("vod_remarks", jSONObject.getString("state"));
                                }
                                jSONArray2.put(jSONObject2);
                                i3++;
                                i2 = 6;
                            }
                        }
                        org.json.JSONObject jSONObject4 = new org.json.JSONObject();
                        jSONObject4.put("page", str2);
                        jSONObject4.put("pagecount", i);
                        jSONObject4.put("limit", 90);
                        jSONObject4.put("total", Integer.MAX_VALUE);
                        jSONObject4.put("list", jSONArray2);
                        return jSONObject4.toString();
                    }
                    jSONObject3 = jSONObject3.getJSONObject("data");
                    strA = "list";
                }
                jSONArray = jSONObject3.getJSONArray(strA);
                if (jSONArray != null) {
                    while (i3 < jSONArray.length()) {
                        jSONObject = jSONArray.getJSONObject(i3);
                        bArr = new byte[i2];
                        // fill-array-data instruction
                        bArr[0] = 51;
                        bArr[1] = 98;
                        bArr[2] = -121;
                        bArr[3] = -61;
                        bArr[4] = -35;
                        bArr[5] = 38;
                        if (jSONObject.has(com.github.catvod.spider.merge.p000a.a.a(bArr, new byte[]{69, 13, -29, -100, -76, 66, -73, -77}))) {
                            jSONObject2 = new org.json.JSONObject();
                            byte[] bArr5 = new byte[i2];
                            // fill-array-data instruction
                            bArr5[0] = -119;
                            bArr5[1] = 87;
                            bArr5[2] = -105;
                            bArr5[3] = -40;
                            bArr5[4] = 69;
                            bArr5[5] = -85;
                            byte[] bArr6 = new byte[i2];
                            // fill-array-data instruction
                            bArr6[0] = 48;
                            bArr6[1] = -41;
                            bArr6[2] = -49;
                            bArr6[3] = -1;
                            bArr6[4] = 86;
                            bArr6[5] = -90;
                            com.github.catvod.spider.merge.p001b.x.d(bArr6, new byte[]{70, -72, -85, -96, 63, -62, 81, 13}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr5, new byte[]{-1, 56, -13, -121, 44, -49, -110, -128}));
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{42, 5, 118, 87, -56, -96, -3, -41}, new byte[]{92, 106, 18, 8, -90, -63, -112, -78}, jSONObject, jSONObject2, "vod_name");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-40, 77, 81, 25, 80, -53, 72}, new byte[]{-82, 34, 53, 70, 32, -94, 43, 107}, jSONObject, jSONObject2, "vod_pic");
                            jSONObject2.put("vod_remarks", jSONObject.getString("vod_remarks"));
                        } else {
                            jSONObject2 = new org.json.JSONObject();
                            byte[] bArr7 = new byte[i2];
                            // fill-array-data instruction
                            bArr7[0] = -32;
                            bArr7[1] = 87;
                            bArr7[2] = -108;
                            bArr7[3] = -9;
                            bArr7[4] = 113;
                            bArr7[5] = 66;
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{111, -57, 94, -29, -31, -49, -35, 94}, new byte[]{1, -94, 38, -105, -115, -90, -77, 53}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr7, new byte[]{-106, 56, -16, -88, 24, 38, -86, -7}));
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{33, 31, 47, 99, -30}, new byte[]{85, 118, 91, 15, -121, -78, 38, 29}, jSONObject, jSONObject2, "vod_name");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-103, -62, 112}, new byte[]{-23, -85, 19, 52, -74, -116, 20, 127}, jSONObject, jSONObject2, "vod_pic");
                            jSONObject2.put("vod_remarks", jSONObject.getString("state"));
                        }
                        jSONArray2.put(jSONObject2);
                        i3++;
                        i2 = 6;
                    }
                }
                org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                jSONObject5.put("page", str2);
                jSONObject5.put("pagecount", i);
                jSONObject5.put("limit", 90);
                jSONObject5.put("total", Integer.MAX_VALUE);
                jSONObject5.put("list", jSONArray2);
                return jSONObject5.toString();
            }
            strA2 = "totalpage";
            i = jSONObject3.getInt(strA2);
        } catch (java.lang.Exception e2) {
            com.github.catvod.crawler.SpiderDebug.log(e2);
        }
        jSONArray = null;
        jSONArray2 = new org.json.JSONArray();
        if (!jSONObject3.has("list")) {
            if (jSONObject3.has("data")) {
                if (jSONObject3.has("data")) {
                    strA = "data";
                    jSONArray = jSONObject3.getJSONArray(strA);
                }
            } else if (jSONObject3.has("data")) {
                strA = "data";
                jSONArray = jSONObject3.getJSONArray(strA);
            }
        } else if (jSONObject3.has("data")) {
            if (jSONObject3.has("data")) {
                strA = "data";
                jSONArray = jSONObject3.getJSONArray(strA);
            }
        } else if (jSONObject3.has("data")) {
            strA = "data";
            jSONArray = jSONObject3.getJSONArray(strA);
        }
        if (jSONArray != null) {
            while (i3 < jSONArray.length()) {
                jSONObject = jSONArray.getJSONObject(i3);
                bArr = new byte[i2];
                // fill-array-data instruction
                bArr[0] = 51;
                bArr[1] = 98;
                bArr[2] = -121;
                bArr[3] = -61;
                bArr[4] = -35;
                bArr[5] = 38;
                if (jSONObject.has(com.github.catvod.spider.merge.p000a.a.a(bArr, new byte[]{69, 13, -29, -100, -76, 66, -73, -77}))) {
                    jSONObject2 = new org.json.JSONObject();
                    byte[] bArr8 = new byte[i2];
                    // fill-array-data instruction
                    bArr8[0] = -119;
                    bArr8[1] = 87;
                    bArr8[2] = -105;
                    bArr8[3] = -40;
                    bArr8[4] = 69;
                    bArr8[5] = -85;
                    byte[] bArr9 = new byte[i2];
                    // fill-array-data instruction
                    bArr9[0] = 48;
                    bArr9[1] = -41;
                    bArr9[2] = -49;
                    bArr9[3] = -1;
                    bArr9[4] = 86;
                    bArr9[5] = -90;
                    com.github.catvod.spider.merge.p001b.x.d(bArr9, new byte[]{70, -72, -85, -96, 63, -62, 81, 13}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr8, new byte[]{-1, 56, -13, -121, 44, -49, -110, -128}));
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{42, 5, 118, 87, -56, -96, -3, -41}, new byte[]{92, 106, 18, 8, -90, -63, -112, -78}, jSONObject, jSONObject2, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-40, 77, 81, 25, 80, -53, 72}, new byte[]{-82, 34, 53, 70, 32, -94, 43, 107}, jSONObject, jSONObject2, "vod_pic");
                    jSONObject2.put("vod_remarks", jSONObject.getString("vod_remarks"));
                } else {
                    jSONObject2 = new org.json.JSONObject();
                    byte[] bArr10 = new byte[i2];
                    // fill-array-data instruction
                    bArr10[0] = -32;
                    bArr10[1] = 87;
                    bArr10[2] = -108;
                    bArr10[3] = -9;
                    bArr10[4] = 113;
                    bArr10[5] = 66;
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{111, -57, 94, -29, -31, -49, -35, 94}, new byte[]{1, -94, 38, -105, -115, -90, -77, 53}, jSONObject, jSONObject2, com.github.catvod.spider.merge.p000a.a.a(bArr10, new byte[]{-106, 56, -16, -88, 24, 38, -86, -7}));
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{33, 31, 47, 99, -30}, new byte[]{85, 118, 91, 15, -121, -78, 38, 29}, jSONObject, jSONObject2, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-103, -62, 112}, new byte[]{-23, -85, 19, 52, -74, -116, 20, 127}, jSONObject, jSONObject2, "vod_pic");
                    jSONObject2.put("vod_remarks", jSONObject.getString("state"));
                }
                jSONArray2.put(jSONObject2);
                i3++;
                i2 = 6;
            }
        }
        org.json.JSONObject jSONObject6 = new org.json.JSONObject();
        jSONObject6.put("page", str2);
        jSONObject6.put("pagecount", i);
        jSONObject6.put("limit", 90);
        jSONObject6.put("total", Integer.MAX_VALUE);
        jSONObject6.put("list", jSONArray2);
        return jSONObject6.toString();
    }

    final java.lang.String d(java.lang.String str) {
        if (str.contains("api.php/app") || str.contains("xgapp")) {
            if (str.contains("dijiaxia")) {
                return com.github.catvod.spider.merge.p001b.r.a(new byte[]{115, -95, -10, 112, -101, 22, -15, 93, 97, -11}, new byte[]{5, -56, -110, 21, -12, 41, -123, 52}, com.github.catvod.spider.merge.p001b.r.b("http://www.dijiaxia.com/api.php/app/"));
            }
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-69, 68, 34, 21, 95, -4, -56, 22, -87, 16}, new byte[]{-51, 45, 70, 112, 48, -61, -68, 127}, com.github.catvod.spider.merge.p001b.r.b(str));
        }
        if (!str.contains(".vod")) {
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-101, 86, -68, -7, -54, -92, 32, -52, -126, 84, -77, -91, -43, -66, 110}, new byte[]{-92, 55, -33, -60, -90, -51, 83, -72}, com.github.catvod.spider.merge.p001b.r.b(str));
        }
        if (str.contains("tv.bulei.cc")) {
            return "https://tv.bulei.cc/api2.php/v1.vod?type=";
        }
        if (str.contains("iopenyun")) {
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-101, 6, -24, 101, 79, -33, -26, 85, -60, 15, -68}, new byte[]{-76, 106, -127, 22, 59, -32, -110, 44}, com.github.catvod.spider.merge.p001b.r.b(str));
        }
        return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-43, -112, -28, -45, 98, 49}, new byte[]{-22, -28, -99, -93, 7, 12, -43, 97}, com.github.catvod.spider.merge.p001b.r.b(str));
    }

    public java.lang.String detailContent(java.util.List<java.lang.String> list) throws org.json.JSONException {
        java.lang.StringBuilder sbB;
        java.lang.String strA;
        java.lang.String string;
        java.lang.String strC = c();
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        if (!strC.contains("api.php/app") && !strC.contains("xgapp")) {
            if (!strC.contains(".vod")) {
                string = "";
            } else if (strC.contains("iopenyun")) {
                sbB = com.github.catvod.spider.merge.p001b.r.b(strC);
                strA = "/detailID?vod_id=";
            } else {
                sbB = com.github.catvod.spider.merge.p001b.r.b(strC);
                strA = "/detail?vod_id=";
            }
            sb.append(string);
            sb.append(list.get(0));
            java.lang.String string2 = sb.toString();
            com.github.catvod.crawler.SpiderDebug.log(string2);
            org.json.JSONObject jSONObject = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(string2, h(string2)));
            org.json.JSONObject jSONObject2 = new org.json.JSONObject();
            org.json.JSONObject jSONObject3 = new org.json.JSONObject();
            b(strC, jSONObject, jSONObject3, list.get(0));
            org.json.JSONArray jSONArray = new org.json.JSONArray();
            jSONArray.put(jSONObject3);
            jSONObject2.put("list", jSONArray);
            return jSONObject2.toString();
        }
        if (strC.contains("dijiaxia")) {
            sbB = com.github.catvod.spider.merge.p001b.r.b("https://www.dijiaxia.com/api.php/app/");
            strA = "video_detail?id=";
        } else if (strC.contains("1010dy")) {
            sbB = com.github.catvod.spider.merge.p001b.r.b("http://www.1010dy.cc/api.php/app/");
            strA = "video_detail?id=";
        } else {
            sbB = com.github.catvod.spider.merge.p001b.r.b(strC);
            strA = "video_detail?id=";
        }
        sbB.append(strA);
        string = sbB.toString();
        sb.append(string);
        sb.append(list.get(0));
        java.lang.String string3 = sb.toString();
        com.github.catvod.crawler.SpiderDebug.log(string3);
        org.json.JSONObject jSONObject4 = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(string3, h(string3)));
        org.json.JSONObject jSONObject5 = new org.json.JSONObject();
        org.json.JSONObject jSONObject6 = new org.json.JSONObject();
        b(strC, jSONObject4, jSONObject6, list.get(0));
        org.json.JSONArray jSONArray2 = new org.json.JSONArray();
        jSONArray2.put(jSONObject6);
        jSONObject5.put("list", jSONArray2);
        return jSONObject5.toString();
    }

    final java.lang.String e(java.lang.String str) {
        if (str.contains("api.php/app") || str.contains("xgapp")) {
            return "&class=筛选class&area=筛选area&lang=筛选lang&year=筛选year&limit=18&pg=#PN#";
        }
        return str.contains(".vod") ? "&class=筛选class&area=筛选area&lang=筛选lang&year=筛选year&by=排序&limit=18&page=#PN#" : "&page=#PN#&area=筛选area&type=筛选class&start=筛选year";
    }

    final java.lang.String f(java.lang.String str) {
        java.lang.StringBuilder sbB;
        java.lang.String strA;
        if (str.contains("api.php/app") || str.contains("xgapp")) {
            sbB = com.github.catvod.spider.merge.p001b.r.b(str);
            strA = "nav?token=";
        } else {
            if (!str.contains(".vod")) {
                return "";
            }
            if (str.contains("iopenyun.com")) {
                sbB = com.github.catvod.spider.merge.p001b.r.b(str);
                strA = "/list?type";
            } else {
                sbB = com.github.catvod.spider.merge.p001b.r.b(str);
                strA = "/types";
            }
        }
        sbB.append(strA);
        return sbB.toString();
    }

    final java.lang.String g(java.lang.String str, org.json.JSONObject jSONObject) {
        byte b = 11;
        java.lang.String str2 = "";
        if (jSONObject != null) {
            java.util.Iterator<java.lang.String> itKeys = jSONObject.keys();
            while (itKeys.hasNext()) {
                java.lang.String next = itKeys.next();
                if (next.equals("class") || next.equals("area") || next.equals("lang") || next.equals("year")) {
                    try {
                        str2 = str2 + "筛选" + next + "+全部=+" + jSONObject.getString(next).replace(",", "+") + com.github.catvod.spider.merge.rfM.d("4F");
                    } catch (org.json.JSONException unused) {
                    }
                }
                b = 11;
            }
        }
        if (str.contains(".vod")) {
            return com.github.catvod.spider.merge.p001b.r.a(new byte[]{-34, -54, 57, 89, 73, -15, -104, 88, 49, -87, 31, 34, 47, -29, 42, 88, 50, -80, 55, 45, 58, -5, 42, 7, -67, 65, -46, -32, 74, -41, -105, -108, 87, -127, -118, -93, -59, 63, 100, 88, 60, -125, 51, 46, 36, -51, 42, 0, -73, 67, -59, -82}, new byte[]{-44, 44, -73, -53, -84, 75, 23, 115}, com.github.catvod.spider.merge.p001b.r.b(str2));
        }
        return (str.contains("api.php/app") || str.contains("xgapp")) ? str2 : "分类+全部=+电影=movie+连续剧=tvplay+综艺=tvshow+动漫=comic+4K=movie_4k+体育=tiyu\n筛选class+全部=+喜剧+爱情+恐怖+动作+科幻+剧情+战争+警匪+犯罪+动画+奇幻+武侠+冒险+枪战+恐怖+悬疑+惊悚+经典+青春+文艺+微电影+古装+历史+运动+农村+惊悚+惊悚+伦理+情色+福利+三级+儿童+网络电影\n筛选area+全部=+大陆+香港+台湾+美国+英国+法国+日本+韩国+德国+泰国+印度+西班牙+加拿大+其他\n筛选year+全部=+2023+2022+2021+2020+2019+2018+2017+2016+2015+2014+2013+2012+2011+2010+2009+2008+2007+2006+2005+2004+2003+2002+2001+2000";
    }

    /* JADX WARN: Can't fix incorrect switch cases order, some code will duplicate */
    /* JADX WARN: Code duplicated, block: B:62:0x0313  */
    /* JADX WARN: Multi-variable type inference failed */
    /* JADX WARN: Type inference failed for: r1v12, types: [org.json.JSONObject] */
    /* JADX WARN: Type inference failed for: r1v15, types: [java.lang.Object, org.json.JSONObject] */
    /* JADX WARN: Type inference failed for: r2v5, types: [org.json.JSONObject] */
    /* JADX WARN: Type inference failed for: r8v5, types: [java.lang.Object, org.json.JSONArray] */
    /* JADX WARN: Type inference failed for: r9v6, types: [int] */
    /* JADX WARN: Type inference failed for: r9v8 */
    /* JADX WARN: Type inference failed for: r9v9 */
    public java.lang.String homeContent(boolean z) throws org.json.JSONException {
        java.lang.String str;
        java.lang.String str2;
        org.json.JSONArray jSONArray;
        java.lang.String str3;
        org.json.JSONArray jSONArray2;
        java.lang.String[] strArr;
        byte b;
        java.lang.String strA;
        com.github.catvod.spider.AppYsV2 appYsV2 = this;
        java.lang.String strF = appYsV2.f(c());
        boolean zIsEmpty = strF.isEmpty();
        java.lang.String strD = com.github.catvod.spider.merge.rfM.d("4F");
        org.json.JSONArray jSONArray3 = null;
        int i = 9;
        int i2 = 2;
        int i3 = 7;
        int i4 = 8;
        if (zIsEmpty) {
            java.lang.String[] strArrSplit = appYsV2.g(strF, null).split(strD)[0].split("\\+");
            jSONArray3 = new org.json.JSONArray();
            for (int i5 = 1; i5 < strArrSplit.length; i5++) {
                java.lang.String[] strArrSplit2 = strArrSplit[i5].trim().split("=");
                if (strArrSplit2.length >= 2) {
                    org.json.JSONObject jSONObject = new org.json.JSONObject();
                    jSONObject.put("type_name", strArrSplit2[0].trim());
                    jSONObject.put("type_id", strArrSplit2[1].trim());
                    jSONArray3.put(jSONObject);
                }
            }
        } else {
            com.github.catvod.crawler.SpiderDebug.log(strF);
            org.json.JSONObject jSONObject2 = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(strF, appYsV2.h(strF)));
            if (jSONObject2.has("list") && (jSONObject2.get("list") instanceof org.json.JSONArray)) {
                strA = "list";
            } else if (jSONObject2.has("data") && (jSONObject2.get("data") instanceof org.json.JSONObject) && jSONObject2.getJSONObject("data").has("list") && (jSONObject2.getJSONObject("data").get("list") instanceof org.json.JSONArray)) {
                jSONArray3 = jSONObject2.getJSONObject("data").getJSONArray("list");
            } else if (jSONObject2.has("data") && (jSONObject2.get("data") instanceof org.json.JSONArray)) {
                strA = "data";
            }
            jSONArray3 = jSONObject2.getJSONArray(strA);
        }
        ?? jSONObject3 = new org.json.JSONObject();
        org.json.JSONArray jSONArray4 = new org.json.JSONArray();
        if (jSONArray3 != null) {
            int i6 = 0;
            while (i6 < jSONArray3.length()) {
                org.json.JSONObject jSONObject4 = jSONArray3.getJSONObject(i6);
                byte[] bArr = new byte[i];
                // fill-array-data instruction
                bArr[0] = -49;
                bArr[1] = 25;
                bArr[2] = 124;
                bArr[3] = 46;
                bArr[4] = -92;
                bArr[5] = 18;
                bArr[6] = -11;
                bArr[7] = -70;
                bArr[8] = -34;
                byte[] bArr2 = new byte[i4];
                // fill-array-data instruction
                bArr2[0] = -69;
                bArr2[1] = 96;
                bArr2[2] = 12;
                bArr2[3] = 75;
                bArr2[4] = -5;
                bArr2[5] = 124;
                bArr2[6] = -108;
                bArr2[7] = -41;
                java.lang.String string = jSONObject4.getString(com.github.catvod.spider.merge.p000a.a.a(bArr, bArr2));
                byte[] bArr3 = new byte[i3];
                // fill-array-data instruction
                bArr3[0] = -106;
                bArr3[1] = 45;
                bArr3[2] = -46;
                bArr3[3] = 63;
                bArr3[4] = -27;
                bArr3[5] = 88;
                bArr3[6] = 35;
                byte[] bArr4 = new byte[i4];
                // fill-array-data instruction
                bArr4[0] = -30;
                bArr4[1] = 84;
                bArr4[2] = -94;
                bArr4[3] = 90;
                bArr4[4] = -70;
                bArr4[5] = 49;
                bArr4[6] = 71;
                bArr4[7] = 30;
                java.lang.String string2 = jSONObject4.getString(com.github.catvod.spider.merge.p000a.a.a(bArr3, bArr4));
                org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                byte[] bArr5 = new byte[i3];
                // fill-array-data instruction
                bArr5[0] = -92;
                bArr5[1] = 94;
                bArr5[2] = -10;
                bArr5[3] = 35;
                bArr5[4] = -64;
                bArr5[5] = 93;
                bArr5[6] = -104;
                byte[] bArr6 = new byte[i4];
                // fill-array-data instruction
                bArr6[0] = -48;
                bArr6[1] = 39;
                bArr6[2] = -122;
                bArr6[3] = 70;
                bArr6[4] = -97;
                bArr6[5] = 52;
                bArr6[6] = -4;
                bArr6[7] = 49;
                jSONObject5.put(com.github.catvod.spider.merge.p000a.a.a(bArr5, bArr6), string2);
                byte[] bArr7 = new byte[i];
                // fill-array-data instruction
                bArr7[0] = -128;
                bArr7[1] = -26;
                bArr7[2] = 39;
                bArr7[3] = 37;
                bArr7[4] = 102;
                bArr7[5] = 55;
                bArr7[6] = 52;
                bArr7[7] = -49;
                bArr7[8] = -111;
                byte[] bArr8 = new byte[i4];
                // fill-array-data instruction
                bArr8[0] = -12;
                bArr8[1] = -97;
                bArr8[2] = 87;
                bArr8[3] = 64;
                bArr8[4] = 57;
                bArr8[5] = 89;
                bArr8[6] = 85;
                bArr8[7] = -94;
                jSONObject5.put(com.github.catvod.spider.merge.p000a.a.a(bArr7, bArr8), string);
                byte[] bArr9 = new byte[i4];
                // fill-array-data instruction
                bArr9[0] = -19;
                bArr9[1] = -58;
                bArr9[2] = 73;
                bArr9[3] = 19;
                bArr9[4] = 104;
                bArr9[5] = 55;
                bArr9[6] = -57;
                bArr9[7] = -126;
                org.json.JSONObject jSONObjectOptJSONObject = jSONObject4.optJSONObject(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-103, -65, 57, 118, 55, 82, -65, -10, -120, -88, 45}, bArr9));
                if (z) {
                    java.lang.String[] strArrSplit3 = appYsV2.g(strF, jSONObjectOptJSONObject).split(strD);
                    ?? jSONArray5 = new org.json.JSONArray();
                    for (?? IsEmpty = strF.isEmpty(); IsEmpty < strArrSplit3.length; IsEmpty++) {
                        java.lang.String strTrim = strArrSplit3[IsEmpty].trim();
                        if (strTrim.isEmpty()) {
                            strF = strF;
                            jSONArray2 = jSONArray3;
                            strArr = strArrSplit3;
                        } else {
                            byte[] bArr10 = new byte[i2];
                            // fill-array-data instruction
                            bArr10[0] = 123;
                            bArr10[1] = -13;
                            byte[] bArr11 = new byte[i4];
                            // fill-array-data instruction
                            bArr11[0] = 39;
                            bArr11[1] = -40;
                            bArr11[2] = 2;
                            bArr11[3] = 72;
                            bArr11[4] = 38;
                            bArr11[5] = -22;
                            bArr11[6] = 9;
                            bArr11[7] = 93;
                            java.lang.String[] strArrSplit4 = strTrim.split(com.github.catvod.spider.merge.p000a.a.a(bArr10, bArr11));
                            java.lang.String strTrim2 = strArrSplit4[0].trim();
                            byte[] bArr12 = new byte[i4];
                            // fill-array-data instruction
                            bArr12[0] = 92;
                            bArr12[1] = 121;
                            bArr12[2] = 86;
                            bArr12[3] = 52;
                            bArr12[4] = -70;
                            bArr12[5] = 100;
                            bArr12[6] = -62;
                            bArr12[7] = -87;
                            if (strTrim2.contains(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-69, -44, -51, -35, 58, -19}, bArr12))) {
                                byte[] bArr13 = new byte[i4];
                                // fill-array-data instruction
                                bArr13[0] = 5;
                                bArr13[1] = -11;
                                bArr13[2] = 2;
                                bArr13[3] = -106;
                                bArr13[4] = -91;
                                bArr13[5] = -18;
                                bArr13[6] = 22;
                                bArr13[7] = -41;
                                java.lang.String strReplace = strTrim2.replace(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-30, 88, -103, 127, 37, 103}, bArr13), "");
                                switch (strReplace.hashCode()) {
                                    case 3002509:
                                        byte[] bArr14 = new byte[i4];
                                        // fill-array-data instruction
                                        bArr14[0] = -25;
                                        bArr14[1] = -35;
                                        bArr14[2] = 125;
                                        bArr14[3] = 75;
                                        bArr14[4] = 74;
                                        bArr14[5] = 12;
                                        bArr14[6] = 8;
                                        bArr14[7] = 20;
                                        if (strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-122, -81, 24, 42}, bArr14))) {
                                            b = 1;
                                        } else {
                                            b = -1;
                                        }
                                        break;
                                    case 3314158:
                                        byte[] bArr15 = new byte[i4];
                                        // fill-array-data instruction
                                        bArr15[0] = -48;
                                        bArr15[1] = -81;
                                        bArr15[2] = 32;
                                        bArr15[3] = 55;
                                        bArr15[4] = -24;
                                        bArr15[5] = 60;
                                        bArr15[6] = 44;
                                        bArr15[7] = -41;
                                        if (strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-68, -50, 78, 80}, bArr15))) {
                                            b = 2;
                                        } else {
                                            b = -1;
                                        }
                                        break;
                                    case 3704893:
                                        byte[] bArr16 = new byte[i4];
                                        // fill-array-data instruction
                                        bArr16[0] = -35;
                                        bArr16[1] = -123;
                                        bArr16[2] = -38;
                                        bArr16[3] = -29;
                                        bArr16[4] = -115;
                                        bArr16[5] = 66;
                                        bArr16[6] = -36;
                                        bArr16[7] = 67;
                                        if (strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-92, -32, -69, -111}, bArr16))) {
                                            b = 3;
                                        } else {
                                            b = -1;
                                        }
                                        break;
                                    case 94742904:
                                        byte[] bArr17 = new byte[i4];
                                        // fill-array-data instruction
                                        bArr17[0] = -30;
                                        bArr17[1] = 68;
                                        bArr17[2] = 6;
                                        bArr17[3] = -126;
                                        bArr17[4] = -14;
                                        bArr17[5] = 35;
                                        bArr17[6] = 72;
                                        bArr17[7] = 112;
                                        if (strReplace.equals(com.github.catvod.spider.merge.p000a.a.a(new byte[]{-127, 40, 103, -15, -127}, bArr17))) {
                                            b = 0;
                                        } else {
                                            b = -1;
                                        }
                                        break;
                                    default:
                                        b = -1;
                                        break;
                                }
                                if (b == 0) {
                                    byte[] bArr18 = new byte[i4];
                                    // fill-array-data instruction
                                    bArr18[0] = 67;
                                    bArr18[1] = -24;
                                    bArr18[2] = -119;
                                    bArr18[3] = -36;
                                    bArr18[4] = -114;
                                    bArr18[5] = -93;
                                    bArr18[6] = -102;
                                    bArr18[7] = -119;
                                    strTrim2 = com.github.catvod.spider.merge.p000a.a.a(new byte[]{-92, 89, 50, 57, 16, 40}, bArr18);
                                } else if (b == 1) {
                                    byte[] bArr19 = new byte[i4];
                                    // fill-array-data instruction
                                    bArr19[0] = 85;
                                    bArr19[1] = 20;
                                    bArr19[2] = 15;
                                    bArr19[3] = 7;
                                    bArr19[4] = -104;
                                    bArr19[5] = 122;
                                    bArr19[6] = 72;
                                    bArr19[7] = 112;
                                    strTrim2 = com.github.catvod.spider.merge.p000a.a.a(new byte[]{-80, -120, -65, -30, 20, -64}, bArr19);
                                } else if (b == 2) {
                                    byte[] bArr20 = new byte[i4];
                                    // fill-array-data instruction
                                    bArr20[0] = -10;
                                    bArr20[1] = 83;
                                    bArr20[2] = -14;
                                    bArr20[3] = 96;
                                    bArr20[4] = 79;
                                    bArr20[5] = 9;
                                    bArr20[6] = 19;
                                    bArr20[7] = -70;
                                    strTrim2 = com.github.catvod.spider.merge.p000a.a.a(new byte[]{30, -4, 95, -120, -25, -119}, bArr20);
                                } else if (b == 3) {
                                    byte[] bArr21 = new byte[i4];
                                    // fill-array-data instruction
                                    bArr21[0] = -3;
                                    bArr21[1] = -63;
                                    bArr21[2] = 101;
                                    bArr21[3] = -22;
                                    bArr21[4] = 38;
                                    bArr21[5] = -7;
                                    bArr21[6] = -60;
                                    bArr21[7] = -27;
                                    strTrim2 = com.github.catvod.spider.merge.p000a.a.a(new byte[]{24, 120, -47, 14, -99, 68}, bArr21);
                                }
                                java.lang.String str4 = strTrim2;
                                strTrim2 = strReplace;
                                str3 = str4;
                            } else {
                                str3 = strTrim2;
                            }
                            ?? jSONObject6 = new org.json.JSONObject();
                            byte[] bArr22 = new byte[i4];
                            // fill-array-data instruction
                            bArr22[0] = 43;
                            bArr22[1] = -14;
                            bArr22[2] = -35;
                            bArr22[3] = -74;
                            bArr22[4] = -38;
                            bArr22[5] = 7;
                            bArr22[6] = 38;
                            bArr22[7] = -22;
                            jSONObject6.put(com.github.catvod.spider.merge.p000a.a.a(new byte[]{64, -105, -92}, bArr22), strTrim2);
                            byte[] bArr23 = new byte[i4];
                            // fill-array-data instruction
                            bArr23[0] = 92;
                            bArr23[1] = 110;
                            bArr23[2] = 121;
                            bArr23[3] = 20;
                            bArr23[4] = -1;
                            bArr23[5] = -124;
                            bArr23[6] = 55;
                            bArr23[7] = 127;
                            jSONObject6.put(com.github.catvod.spider.merge.p000a.a.a(new byte[]{50, 15, 20, 113}, bArr23), str3);
                            org.json.JSONArray jSONArray6 = new org.json.JSONArray();
                            int i7 = 1;
                            while (i7 < strArrSplit4.length) {
                                org.json.JSONObject jSONObject7 = new org.json.JSONObject();
                                java.lang.String strTrim3 = strArrSplit4[i7].trim();
                                org.json.JSONArray jSONArray7 = jSONArray3;
                                java.lang.String[] strArr2 = strArrSplit4;
                                int iIndexOf = strTrim3.indexOf("=");
                                if (iIndexOf == -1) {
                                    jSONObject7.put("n", strTrim3);
                                    jSONObject7.put("v", strTrim3);
                                } else {
                                    jSONObject7.put("n", strTrim3.substring(0, iIndexOf).trim());
                                    jSONObject7.put("v", strTrim3.substring(iIndexOf + 1).trim());
                                }
                                jSONArray6.put(jSONObject7);
                                i7++;
                                jSONArray3 = jSONArray7;
                                strArrSplit3 = strArrSplit3;
                                strArrSplit4 = strArr2;
                            }
                            jSONArray2 = jSONArray3;
                            strArr = strArrSplit3;
                            jSONObject6.put("value", jSONArray6);
                            jSONArray5.put(jSONObject6);
                        }
                        jSONArray3 = jSONArray2;
                        strArrSplit3 = strArr;
                        strD = strD;
                        strF = strF;
                        i2 = 2;
                        i4 = 8;
                    }
                    str = strF;
                    str2 = strD;
                    jSONArray = jSONArray3;
                    if (!jSONObject3.has("filters")) {
                        jSONObject3.put("filters", new org.json.JSONObject());
                    }
                    jSONObject3.getJSONObject("filters").put(string2, jSONArray5);
                } else {
                    str = strF;
                    str2 = strD;
                    jSONArray = jSONArray3;
                }
                jSONArray4.put(jSONObject5);
                i6++;
                appYsV2 = this;
                jSONArray3 = jSONArray;
                strD = str2;
                strF = str;
                i = 9;
                i2 = 2;
                i3 = 7;
                i4 = 8;
            }
        }
        jSONObject3.put("class", jSONArray4);
        return jSONObject3.toString();
    }

    /* JADX WARN: Code duplicated, block: B:15:0x0080  */
    /* JADX WARN: Code duplicated, block: B:16:0x009e  */
    /* JADX WARN: Code duplicated, block: B:19:0x00b8  */
    /* JADX WARN: Code duplicated, block: B:22:0x00d1 A[LOOP:0: B:20:0x00cb->B:22:0x00d1, LOOP_END] */
    /* JADX WARN: Code duplicated, block: B:23:0x0156  */
    /* JADX WARN: Code duplicated, block: B:25:0x0172  */
    /* JADX WARN: Code duplicated, block: B:29:0x0192  */
    /* JADX WARN: Code duplicated, block: B:32:0x019f  */
    /* JADX WARN: Code duplicated, block: B:35:0x01bc  */
    /* JADX WARN: Code duplicated, block: B:43:0x0231 A[SYNTHETIC] */
    public java.lang.String homeVideoContent() throws org.json.JSONException {
        java.lang.StringBuilder sbB;
        java.lang.String strA;
        java.lang.String strA2;
        boolean z;
        org.json.JSONObject jSONObject;
        org.json.JSONArray jSONArray;
        java.util.ArrayList<org.json.JSONArray> arrayList;
        java.util.ArrayList arrayList2;
        int i;
        org.json.JSONObject jSONObject2;
        java.lang.String string;
        org.json.JSONArray jSONArray2;
        int i2;
        java.lang.String strC = c();
        if (!strC.contains("api.php/app") && !strC.contains("xgapp")) {
            if (strC.contains(".vod")) {
                sbB = com.github.catvod.spider.merge.p001b.r.b(strC);
                strA = "/vodPhbAll";
            } else {
                strA2 = "";
            }
            if (strA2.isEmpty()) {
                java.lang.StringBuilder sb = new java.lang.StringBuilder();
                sb.append(d(strC));
                strA2 = com.github.catvod.spider.merge.p001b.r.a(new byte[]{-74, 83, -73, -79, -101, 59, 93, -60, -68, 89, -4, -23, -40, 124, 95, -64, -70, 1, -25, -84, -121, 109, 72, -104, -3, 79, -75, -71, -116, 105, 16}, new byte[]{-37, 60, -63, -40, -2, 29, 45, -91}, sb);
                z = true;
            } else {
                z = false;
            }
            com.github.catvod.crawler.SpiderDebug.log(strA2);
            jSONObject = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(strA2, h(strA2)));
            jSONArray = new org.json.JSONArray();
            if (z) {
                jSONArray2 = jSONObject.getJSONArray("data");
                for (i2 = 0; i2 < jSONArray2.length(); i2++) {
                    org.json.JSONObject jSONObject3 = jSONArray2.getJSONObject(i2);
                    org.json.JSONObject jSONObject4 = new org.json.JSONObject();
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-39, 86, -34, 71, -96, 81, 4, 118}, new byte[]{-73, 51, -90, 51, -52, 56, 106, 29}, jSONObject3, jSONObject4, "vod_id");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-30, -48, -74, 66, 125}, new byte[]{-106, -71, -62, 46, 24, -120, -58, 120}, jSONObject3, jSONObject4, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-3, -22, -15}, new byte[]{-115, -125, -110, -36, -82, -82, -22, 77}, jSONObject3, jSONObject4, "vod_pic");
                    jSONObject4.put("vod_remarks", jSONObject3.getString("state"));
                    jSONArray.put(jSONObject4);
                }
            } else {
                arrayList = new java.util.ArrayList<>();
                a(jSONObject, "vlist", arrayList);
                if (arrayList.isEmpty()) {
                    a(jSONObject, "vod_list", arrayList);
                }
                arrayList2 = new java.util.ArrayList();
                for (org.json.JSONArray jSONArray3 : arrayList) {
                    for (i = 0; i < jSONArray3.length(); i++) {
                        jSONObject2 = jSONArray3.getJSONObject(i);
                        string = jSONObject2.getString("vod_id");
                        if (arrayList2.contains(string)) {
                            arrayList2.add(string);
                            org.json.JSONObject jSONObject5 = new org.json.JSONObject();
                            jSONObject5.put("vod_id", string);
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-59, 102, -16, -3, -53, -94, 115, 9}, new byte[]{-77, 9, -108, -94, -91, -61, 30, 108}, jSONObject2, jSONObject5, "vod_name");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-42, -126, 22, 21, -90, -113, -79}, new byte[]{-96, -19, 114, 74, -42, -26, -46, -92}, jSONObject2, jSONObject5, "vod_pic");
                            jSONObject5.put("vod_remarks", jSONObject2.getString("vod_remarks"));
                            jSONArray.put(jSONObject5);
                        }
                    }
                }
            }
            org.json.JSONObject jSONObject6 = new org.json.JSONObject();
            jSONObject6.put("list", jSONArray);
            return jSONObject6.toString();
        }
        sbB = com.github.catvod.spider.merge.p001b.r.b(strC);
        strA = "index_video?token=";
        sbB.append(strA);
        strA2 = sbB.toString();
        if (strA2.isEmpty()) {
            java.lang.StringBuilder sb2 = new java.lang.StringBuilder();
            sb2.append(d(strC));
            strA2 = com.github.catvod.spider.merge.p001b.r.a(new byte[]{-74, 83, -73, -79, -101, 59, 93, -60, -68, 89, -4, -23, -40, 124, 95, -64, -70, 1, -25, -84, -121, 109, 72, -104, -3, 79, -75, -71, -116, 105, 16}, new byte[]{-37, 60, -63, -40, -2, 29, 45, -91}, sb2);
            z = true;
        } else {
            z = false;
        }
        com.github.catvod.crawler.SpiderDebug.log(strA2);
        jSONObject = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(strA2, h(strA2)));
        jSONArray = new org.json.JSONArray();
        if (z) {
            jSONArray2 = jSONObject.getJSONArray("data");
            while (i2 < jSONArray2.length()) {
                org.json.JSONObject jSONObject7 = jSONArray2.getJSONObject(i2);
                org.json.JSONObject jSONObject8 = new org.json.JSONObject();
                com.github.catvod.spider.merge.p001b.x.d(new byte[]{-39, 86, -34, 71, -96, 81, 4, 118}, new byte[]{-73, 51, -90, 51, -52, 56, 106, 29}, jSONObject7, jSONObject8, "vod_id");
                com.github.catvod.spider.merge.p001b.x.d(new byte[]{-30, -48, -74, 66, 125}, new byte[]{-106, -71, -62, 46, 24, -120, -58, 120}, jSONObject7, jSONObject8, "vod_name");
                com.github.catvod.spider.merge.p001b.x.d(new byte[]{-3, -22, -15}, new byte[]{-115, -125, -110, -36, -82, -82, -22, 77}, jSONObject7, jSONObject8, "vod_pic");
                jSONObject8.put("vod_remarks", jSONObject7.getString("state"));
                jSONArray.put(jSONObject8);
            }
        } else {
            arrayList = new java.util.ArrayList<>();
            a(jSONObject, "vlist", arrayList);
            if (arrayList.isEmpty()) {
                a(jSONObject, "vod_list", arrayList);
            }
            arrayList2 = new java.util.ArrayList();
            while (r0.hasNext()) {
                while (i < jSONArray3.length()) {
                    jSONObject2 = jSONArray3.getJSONObject(i);
                    string = jSONObject2.getString("vod_id");
                    if (arrayList2.contains(string)) {
                        arrayList2.add(string);
                        org.json.JSONObject jSONObject9 = new org.json.JSONObject();
                        jSONObject9.put("vod_id", string);
                        com.github.catvod.spider.merge.p001b.x.d(new byte[]{-59, 102, -16, -3, -53, -94, 115, 9}, new byte[]{-77, 9, -108, -94, -91, -61, 30, 108}, jSONObject2, jSONObject9, "vod_name");
                        com.github.catvod.spider.merge.p001b.x.d(new byte[]{-42, -126, 22, 21, -90, -113, -79}, new byte[]{-96, -19, 114, 74, -42, -26, -46, -92}, jSONObject2, jSONObject9, "vod_pic");
                        jSONObject9.put("vod_remarks", jSONObject2.getString("vod_remarks"));
                        jSONArray.put(jSONObject9);
                    }
                }
            }
        }
        org.json.JSONObject jSONObject10 = new org.json.JSONObject();
        jSONObject10.put("list", jSONArray);
        return jSONObject10.toString();
    }

    public void init(android.content.Context context, java.lang.String str) {
        super.init(context, str);
        try {
            this.b = str.split("###");
        } catch (java.lang.Exception unused) {
        }
    }

    public boolean isVideoFormat(java.lang.String str) {
        return com.github.catvod.spider.merge.p014p.e0.n(str);
    }

    public boolean manualVideoCheck() {
        return true;
    }

    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) throws org.json.JSONException {
        org.json.JSONObject jSONObject;
        java.lang.String strA;
        org.json.JSONObject jSONObject2;
        boolean z;
        int i = 6;
        if (str.contains("fanqie") && com.github.catvod.spider.merge.p014p.e0.n(str2)) {
            jSONObject = new org.json.JSONObject();
            jSONObject.put("parse", 0);
            jSONObject.put("playUrl", "");
            strA = "url";
        } else {
            java.util.ArrayList<java.lang.String> arrayList = this.a.get(str);
            if (arrayList == null) {
                arrayList = new java.util.ArrayList<>();
            }
            if (!arrayList.isEmpty()) {
                java.util.Iterator<java.lang.String> it = arrayList.iterator();
                java.lang.String str3 = "";
                while (true) {
                    jSONObject2 = null;
                    if (!it.hasNext()) {
                        if (!str3.isEmpty()) {
                            jSONObject2 = new org.json.JSONObject();
                            jSONObject2.put("parse", 1);
                            jSONObject2.put("playUrl", str3);
                            jSONObject2.put("url", str2);
                            break;
                        }
                        break;
                    }
                    java.lang.String next = it.next();
                    if (!next.isEmpty() && !next.equals("null")) {
                        java.lang.String strL = com.github.catvod.spider.merge.p011m.c.l(next + str2, null);
                        try {
                            jSONObject2 = jsonParse(str2, strL);
                        } catch (java.lang.Throwable unused) {
                        }
                        if (jSONObject2 != null && jSONObject2.has("url")) {
                            byte[] bArr = new byte[i];
                            // fill-array-data instruction
                            bArr[0] = 3;
                            bArr[1] = 111;
                            bArr[2] = -119;
                            bArr[3] = -30;
                            bArr[4] = 64;
                            bArr[5] = 98;
                            if (jSONObject2.has(com.github.catvod.spider.merge.p000a.a.a(bArr, new byte[]{107, 10, -24, -122, 37, 16, -70, 36}))) {
                                byte[] bArr2 = new byte[i];
                                // fill-array-data instruction
                                bArr2[0] = -106;
                                bArr2[1] = -15;
                                bArr2[2] = -22;
                                bArr2[3] = 33;
                                bArr2[4] = 97;
                                bArr2[5] = -62;
                                byte[] bArr3 = new byte[i];
                                // fill-array-data instruction
                                bArr3[0] = 60;
                                bArr3[1] = 125;
                                bArr3[2] = -92;
                                bArr3[3] = -115;
                                bArr3[4] = 12;
                                bArr3[5] = -33;
                                jSONObject2.put(com.github.catvod.spider.merge.p000a.a.a(bArr2, new byte[]{-2, -108, -117, 69, 4, -80, -36, 64}), jSONObject2.getJSONObject(com.github.catvod.spider.merge.p000a.a.a(bArr3, new byte[]{84, 24, -59, -23, 105, -83, 3, -117})).toString());
                                break;
                            }
                        }
                        if (strL.contains("<html")) {
                            java.util.regex.Pattern[] patternArr = f;
                            int length = patternArr.length;
                            int i2 = 0;
                            while (true) {
                                if (i2 >= length) {
                                    z = false;
                                    break;
                                }
                                if (patternArr[i2].matcher(strL).find()) {
                                    z = true;
                                    break;
                                }
                                i2++;
                            }
                            if (z) {
                                str3 = next;
                            }
                        }
                    }
                    i = 6;
                }
                if (jSONObject2 != null) {
                    return jSONObject2.toString();
                }
            }
            if (com.github.catvod.spider.merge.p014p.e0.n(str2)) {
                jSONObject = new org.json.JSONObject();
                jSONObject.put("parse", 0);
                jSONObject.put("playUrl", "");
                strA = "url";
            } else {
                jSONObject = new org.json.JSONObject();
                jSONObject.put("parse", 1);
                jSONObject.put("jx", "1");
                strA = "url";
            }
        }
        jSONObject.put(strA, str2);
        return jSONObject.toString();
    }

    /* JADX WARN: Code duplicated, block: B:24:0x0134  */
    /* JADX WARN: Code duplicated, block: B:27:0x013b  */
    /* JADX WARN: Code duplicated, block: B:29:0x0157  */
    /* JADX WARN: Code duplicated, block: B:30:0x01ca  */
    public java.lang.String searchContent(java.lang.String str, boolean z) throws org.json.JSONException {
        org.json.JSONArray jSONArray;
        java.lang.String strA;
        int i;
        org.json.JSONObject jSONObject;
        org.json.JSONObject jSONObject2;
        java.lang.String strA2;
        java.lang.String strA3;
        java.lang.String strI = i(c(), java.net.URLEncoder.encode(str));
        org.json.JSONObject jSONObject3 = new org.json.JSONObject(com.github.catvod.spider.merge.p011m.c.l(strI, h(strI)));
        org.json.JSONArray jSONArray2 = new org.json.JSONArray();
        if (jSONObject3.has("list") && (jSONObject3.get("list") instanceof org.json.JSONArray)) {
            strA = "list";
        } else {
            if (!jSONObject3.has("data") || !(jSONObject3.get("data") instanceof org.json.JSONObject) || !jSONObject3.getJSONObject("data").has("list") || !(jSONObject3.getJSONObject("data").get("list") instanceof org.json.JSONArray)) {
                if (jSONObject3.has("data") && (jSONObject3.get("data") instanceof org.json.JSONArray)) {
                    strA = "data";
                } else {
                    jSONArray = null;
                }
                if (jSONArray != null) {
                    for (i = 0; i < jSONArray.length(); i++) {
                        jSONObject = jSONArray.getJSONObject(i);
                        if (jSONObject.has("vod_id")) {
                            jSONObject2 = new org.json.JSONObject();
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{48, 100, -47, -101, 112, 4}, new byte[]{70, 11, -75, -60, 25, 96, 30, 102}, jSONObject, jSONObject2, "vod_id");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{56, 108, 107, 109, -35, -80, 90, 49}, new byte[]{78, 3, 15, 50, -77, -47, 55, 84}, jSONObject, jSONObject2, "vod_name");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-52, 126, 95, -62, -127, -126, -69}, new byte[]{-70, 17, 59, -99, -15, -21, -40, 78}, jSONObject, jSONObject2, "vod_pic");
                            strA2 = "vod_remarks";
                            strA3 = "vod_remarks";
                        } else {
                            jSONObject2 = new org.json.JSONObject();
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-94, -41, -23, 61, -25, 116, 119, 52}, new byte[]{-52, -78, -111, 73, -117, 29, 25, 95}, jSONObject, jSONObject2, "vod_id");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-125, -82, 114, 67, 1}, new byte[]{-9, -57, 6, 47, 100, 54, -54, 24}, jSONObject, jSONObject2, "vod_name");
                            com.github.catvod.spider.merge.p001b.x.d(new byte[]{-47, -81, 17}, new byte[]{-95, -58, 114, -87, 59, -65, -67, -117}, jSONObject, jSONObject2, "vod_pic");
                            strA2 = "vod_remarks";
                            strA3 = "state";
                        }
                        jSONObject2.put(strA2, jSONObject.getString(strA3));
                        jSONArray2.put(jSONObject2);
                    }
                }
                org.json.JSONObject jSONObject4 = new org.json.JSONObject();
                jSONObject4.put("list", jSONArray2);
                return jSONObject4.toString();
            }
            jSONObject3 = jSONObject3.getJSONObject("data");
            strA = "list";
        }
        jSONArray = jSONObject3.getJSONArray(strA);
        if (jSONArray != null) {
            while (i < jSONArray.length()) {
                jSONObject = jSONArray.getJSONObject(i);
                if (jSONObject.has("vod_id")) {
                    jSONObject2 = new org.json.JSONObject();
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{48, 100, -47, -101, 112, 4}, new byte[]{70, 11, -75, -60, 25, 96, 30, 102}, jSONObject, jSONObject2, "vod_id");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{56, 108, 107, 109, -35, -80, 90, 49}, new byte[]{78, 3, 15, 50, -77, -47, 55, 84}, jSONObject, jSONObject2, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-52, 126, 95, -62, -127, -126, -69}, new byte[]{-70, 17, 59, -99, -15, -21, -40, 78}, jSONObject, jSONObject2, "vod_pic");
                    strA2 = "vod_remarks";
                    strA3 = "vod_remarks";
                } else {
                    jSONObject2 = new org.json.JSONObject();
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-94, -41, -23, 61, -25, 116, 119, 52}, new byte[]{-52, -78, -111, 73, -117, 29, 25, 95}, jSONObject, jSONObject2, "vod_id");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-125, -82, 114, 67, 1}, new byte[]{-9, -57, 6, 47, 100, 54, -54, 24}, jSONObject, jSONObject2, "vod_name");
                    com.github.catvod.spider.merge.p001b.x.d(new byte[]{-47, -81, 17}, new byte[]{-95, -58, 114, -87, 59, -65, -67, -117}, jSONObject, jSONObject2, "vod_pic");
                    strA2 = "vod_remarks";
                    strA3 = "state";
                }
                jSONObject2.put(strA2, jSONObject.getString(strA3));
                jSONArray2.put(jSONObject2);
            }
        }
        org.json.JSONObject jSONObject5 = new org.json.JSONObject();
        jSONObject5.put("list", jSONArray2);
        return jSONObject5.toString();
    }
}
