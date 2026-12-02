package com.github.catvod.spider;

/* JADX INFO: loaded from: /tmp/spider-analysis/fty_classes.dex */
public class Fy extends com.github.catvod.crawler.Spider {
    private static final java.util.Map<java.lang.Character, java.lang.String> q;
    private final java.util.Map<java.lang.String, java.lang.String> yq = new java.util.LinkedHashMap();
    private static final java.util.regex.Pattern SN = java.util.regex.Pattern.compile("/detail/(\\d+)\\.html");
    private static final java.util.regex.Pattern N = java.util.regex.Pattern.compile("/play/(.*?)\\.html");
    private static final java.util.regex.Pattern tF = java.util.regex.Pattern.compile("(\\d+)\\s*/");
    private static final java.util.regex.Pattern zH = java.util.regex.Pattern.compile("\\d+/(\\d+)页");
    private static final java.util.regex.Pattern i = java.util.regex.Pattern.compile("(https?://[^\\s\"'<>]+\\.(?:m3u8|mp4)[^\\s\"'<>]*)");
    private static final java.util.regex.Pattern t0 = java.util.regex.Pattern.compile("data-te=\"([^\"]+)\"|data-token=\"([^\"]+)\"|\\btoken[\"']?\\s*[:=]\\s*[\"']([^\"']+)");
    private static final java.util.Map<java.lang.String, java.lang.String> Gc = new java.util.LinkedHashMap();
    private static final java.util.Map<java.lang.String, java.lang.Long> M = new java.util.HashMap();
    private static final java.util.Map<java.lang.String, java.lang.String> KJ = new java.util.LinkedHashMap();

    static {
        java.util.HashMap map = new java.util.HashMap();
        q = map;
        map.put('0', "oO");
        map.put('1', "lLiI");
        map.put('2', "zZ");
        map.put('5', "sS");
        map.put('8', "bB");
        map.put('6', "gG");
        map.put('3', "eE");
        map.put('9', "gGqQ");
        map.put('4', "aA");
        map.put('7', "tT");
    }

    private static boolean B(java.lang.String str) {
        return str.contains("captcha.php?type=verify") || str.contains("系统安全验证");
    }

    private static org.json.JSONObject F5(java.lang.String str) {
        if (com.github.catvod.spider.merge.SC.ee(str)) {
            return null;
        }
        try {
            try {
                return new org.json.JSONObject(str);
            } catch (java.lang.Exception unused) {
                return new org.json.JSONObject(str.replaceAll("([{,]\\s*)(\\w+)\\s*:", "$1\"$2\":"));
            }
        } catch (java.lang.Exception unused2) {
            return null;
        }
    }

    private static boolean G(java.lang.String str) {
        return str.contains("/api/vod/demo/playlist.m3u8") || str.contains("yun.jiexicn.top") || str.contains("console.lookbook.top");
    }

    private static java.lang.String G4(java.util.List<java.lang.String> list, java.lang.String str) {
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        for (java.lang.String str2 : list) {
            if (sb.length() > 0) {
                sb.append(str);
            }
            if (str2 == null) {
                str2 = "";
            }
            sb.append(str2);
        }
        return sb.toString();
    }

    private org.json.JSONObject Gc() throws org.json.JSONException {
        java.lang.String[] strArr;
        org.json.JSONArray jSONArray;
        org.json.JSONArray jSONArrayS;
        char c = 0;
        int i2 = 4;
        org.json.JSONArray jSONArrayS2 = s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"大陆", "大陆"}, new java.lang.String[]{"香港", "香港"}, new java.lang.String[]{"台湾", "台湾"}, new java.lang.String[]{"美国", "美国"}, new java.lang.String[]{"韩国", "韩国"}, new java.lang.String[]{"日本", "日本"}, new java.lang.String[]{"泰国", "泰国"}, new java.lang.String[]{"新加坡", "新加坡"}, new java.lang.String[]{"马来西亚", "马来西亚"}, new java.lang.String[]{"印度", "印度"}, new java.lang.String[]{"英国", "英国"}, new java.lang.String[]{"法国", "法国"}, new java.lang.String[]{"加拿大", "加拿大"}, new java.lang.String[]{"西班牙", "西班牙"}, new java.lang.String[]{"俄罗斯", "俄罗斯"}, new java.lang.String[]{"其它", "其它"}});
        org.json.JSONArray jSONArray2 = new org.json.JSONArray();
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("n", "全部");
        jSONObject.put("v", "");
        jSONArray2.put(jSONObject);
        for (int i3 = 2026; i3 > 2003; i3--) {
            org.json.JSONObject jSONObject2 = new org.json.JSONObject();
            jSONObject2.put("n", java.lang.String.valueOf(i3));
            jSONObject2.put("v", java.lang.String.valueOf(i3));
            jSONArray2.put(jSONObject2);
        }
        org.json.JSONArray jSONArrayS3 = s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"国语", "国语"}, new java.lang.String[]{"英语", "英语"}, new java.lang.String[]{"粤语", "粤语"}, new java.lang.String[]{"闽南语", "闽南语"}, new java.lang.String[]{"韩语", "韩语"}, new java.lang.String[]{"日语", "日语"}, new java.lang.String[]{"法语", "法语"}, new java.lang.String[]{"德语", "德语"}, new java.lang.String[]{"其它", "其它"}});
        org.json.JSONArray jSONArrayS4 = s(new java.lang.String[][]{new java.lang.String[]{"时间", "time"}, new java.lang.String[]{"人气", "hits"}, new java.lang.String[]{"评分", "score"}});
        org.json.JSONArray jSONArray3 = new org.json.JSONArray();
        org.json.JSONObject jSONObject3 = new org.json.JSONObject();
        jSONObject3.put("n", "全部");
        jSONObject3.put("v", "");
        jSONArray3.put(jSONObject3);
        for (char c2 = 'A'; c2 <= 'Z'; c2 = (char) (c2 + 1)) {
            org.json.JSONObject jSONObject4 = new org.json.JSONObject();
            jSONObject4.put("n", java.lang.String.valueOf(c2));
            jSONObject4.put("v", java.lang.String.valueOf(c2));
            jSONArray3.put(jSONObject4);
        }
        org.json.JSONObject jSONObject5 = new org.json.JSONObject();
        jSONObject5.put("n", "0-9");
        jSONObject5.put("v", "0-9");
        jSONArray3.put(jSONObject5);
        org.json.JSONObject jSONObject6 = new org.json.JSONObject();
        java.lang.String[] strArr2 = {"2", "1", "4", "3"};
        int i4 = 0;
        while (i4 < i2) {
            java.lang.String str = strArr2[i4];
            org.json.JSONArray jSONArray4 = new org.json.JSONArray();
            if ("2".equals(str)) {
                strArr = strArr2;
                java.lang.String[][] strArr3 = new java.lang.String[i2][];
                strArr3[c] = new java.lang.String[]{"全部", "2"};
                strArr3[1] = new java.lang.String[]{"国产剧", "13"};
                strArr3[2] = new java.lang.String[]{"日韩剧", "15"};
                strArr3[3] = new java.lang.String[]{"海外剧", "16"};
                jSONArray = s(strArr3);
            } else {
                strArr = strArr2;
                if ("1".equals(str)) {
                    java.lang.String[][] strArr4 = new java.lang.String[7][];
                    strArr4[c] = new java.lang.String[]{"全部", "1"};
                    strArr4[1] = new java.lang.String[]{"动作片", "6"};
                    strArr4[2] = new java.lang.String[]{"喜剧片", "7"};
                    strArr4[3] = new java.lang.String[]{"恐怖片", "8"};
                    strArr4[4] = new java.lang.String[]{"科幻片", "9"};
                    strArr4[5] = new java.lang.String[]{"爱情片", "10"};
                    strArr4[6] = new java.lang.String[]{"剧情片", "11"};
                    jSONArray = s(strArr4);
                } else if ("4".equals(str)) {
                    java.lang.String[][] strArr5 = new java.lang.String[3][];
                    strArr5[c] = new java.lang.String[]{"全部", "4"};
                    strArr5[1] = new java.lang.String[]{"国产动漫", "25"};
                    strArr5[2] = new java.lang.String[]{"日韩动漫", "26"};
                    jSONArray = s(strArr5);
                } else if ("3".equals(str)) {
                    java.lang.String[][] strArr6 = new java.lang.String[3][];
                    strArr6[c] = new java.lang.String[]{"全部", "3"};
                    strArr6[1] = new java.lang.String[]{"大陆综艺", "21"};
                    strArr6[2] = new java.lang.String[]{"日韩综艺", "22"};
                    jSONArray = s(strArr6);
                } else {
                    jSONArray = new org.json.JSONArray();
                }
            }
            jSONArray4.put(t0("type", "类型", jSONArray));
            int i5 = i4;
            org.json.JSONObject jSONObject7 = jSONObject6;
            org.json.JSONArray jSONArray5 = jSONArrayS4;
            org.json.JSONArray jSONArray6 = jSONArray3;
            org.json.JSONArray jSONArray7 = jSONArrayS3;
            org.json.JSONArray jSONArray8 = jSONArray2;
            if ("2".equals(str)) {
                jSONArrayS = s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"古装", "古装"}, new java.lang.String[]{"战争", "战争"}, new java.lang.String[]{"青春偶像", "青春偶像"}, new java.lang.String[]{"喜剧", "喜剧"}, new java.lang.String[]{"家庭", "家庭"}, new java.lang.String[]{"犯罪", "犯罪"}, new java.lang.String[]{"动作", "动作"}, new java.lang.String[]{"奇幻", "奇幻"}, new java.lang.String[]{"剧情", "剧情"}, new java.lang.String[]{"历史", "历史"}, new java.lang.String[]{"经典", "经典"}, new java.lang.String[]{"乡村", "乡村"}, new java.lang.String[]{"情景", "情景"}, new java.lang.String[]{"商战", "商战"}, new java.lang.String[]{"网剧", "网剧"}, new java.lang.String[]{"其他", "其他"}});
            } else {
                if ("1".equals(str)) {
                    jSONArrayS = s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"喜剧", "喜剧"}, new java.lang.String[]{"爱情", "爱情"}, new java.lang.String[]{"恐怖", "恐怖"}, new java.lang.String[]{"动作", "动作"}, new java.lang.String[]{"科幻", "科幻"}, new java.lang.String[]{"剧情", "剧情"}, new java.lang.String[]{"战争", "战争"}, new java.lang.String[]{"警匪", "警匪"}, new java.lang.String[]{"犯罪", "犯罪"}, new java.lang.String[]{"动画", "动画"}, new java.lang.String[]{"奇幻", "奇幻"}, new java.lang.String[]{"武侠", "武侠"}, new java.lang.String[]{"冒险", "冒险"}, new java.lang.String[]{"枪战", "枪战"}, new java.lang.String[]{"悬疑", "悬疑"}, new java.lang.String[]{"惊悚", "惊悚"}, new java.lang.String[]{"经典", "经典"}, new java.lang.String[]{"青春", "青春"}, new java.lang.String[]{"文艺", "文艺"}, new java.lang.String[]{"微电影", "微电影"}, new java.lang.String[]{"古装", "古装"}, new java.lang.String[]{"历史", "历史"}, new java.lang.String[]{"运动", "运动"}, new java.lang.String[]{"农村", "农村"}, new java.lang.String[]{"儿童", "儿童"}, new java.lang.String[]{"网络电影", "网络电影"}});
                } else if ("4".equals(str)) {
                    jSONArrayS = s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"情感", "情感"}, new java.lang.String[]{"科幻", "科幻"}, new java.lang.String[]{"热血", "热血"}, new java.lang.String[]{"推理", "推理"}, new java.lang.String[]{"搞笑", "搞笑"}, new java.lang.String[]{"冒险", "冒险"}, new java.lang.String[]{"奇幻", "奇幻"}, new java.lang.String[]{"战斗", "战斗"}, new java.lang.String[]{"校园", "校园"}, new java.lang.String[]{"萝莉", "萝莉"}, new java.lang.String[]{"治愈", "治愈"}, new java.lang.String[]{"原创", "原创"}, new java.lang.String[]{"亲子", "亲子"}, new java.lang.String[]{"益智", "益智"}, new java.lang.String[]{"励志", "励志"}, new java.lang.String[]{"其他", "其他"}});
                } else {
                    jSONArrayS = "3".equals(str) ? s(new java.lang.String[][]{new java.lang.String[]{"全部", ""}, new java.lang.String[]{"选秀", "选秀"}, new java.lang.String[]{"情感", "情感"}, new java.lang.String[]{"访谈", "访谈"}, new java.lang.String[]{"播报", "播报"}, new java.lang.String[]{"音乐", "音乐"}, new java.lang.String[]{"美食", "美食"}, new java.lang.String[]{"旅游", "旅游"}, new java.lang.String[]{"搞笑", "搞笑"}, new java.lang.String[]{"游戏", "游戏"}, new java.lang.String[]{"亲子", "亲子"}, new java.lang.String[]{"其它", "其它"}}) : new org.json.JSONArray();
                }
                jSONArray4.put(t0("class", "剧情", jSONArrayS));
                jSONArray4.put(t0("area", "地区", jSONArrayS2));
                jSONArray4.put(t0("year", "年份", jSONArray8));
                jSONArray4.put(t0("lang", "语言", jSONArray7));
                jSONArray4.put(t0("letter", "字母", jSONArray6));
                jSONArray4.put(t0("orderBy", "排序", jSONArray5));
                jSONObject7.put(str, jSONArray4);
                i4 = i5 + 1;
                jSONArrayS3 = jSONArray7;
                jSONArray3 = jSONArray6;
                jSONArrayS4 = jSONArray5;
                strArr2 = strArr;
                c = 0;
                i2 = 4;
                jSONObject6 = jSONObject7;
                jSONArray2 = jSONArray8;
            }
            jSONArray4.put(t0("class", "剧情", jSONArrayS));
            jSONArray4.put(t0("area", "地区", jSONArrayS2));
            jSONArray4.put(t0("year", "年份", jSONArray8));
            jSONArray4.put(t0("lang", "语言", jSONArray7));
            jSONArray4.put(t0("letter", "字母", jSONArray6));
            jSONArray4.put(t0("orderBy", "排序", jSONArray5));
            jSONObject7.put(str, jSONArray4);
            i4 = i5 + 1;
            jSONArrayS3 = jSONArray7;
            jSONArray3 = jSONArray6;
            jSONArrayS4 = jSONArray5;
            strArr2 = strArr;
            c = 0;
            i2 = 4;
            jSONObject6 = jSONObject7;
            jSONArray2 = jSONArray8;
        }
        org.json.JSONArray jSONArray9 = jSONArray2;
        org.json.JSONObject jSONObject8 = jSONObject6;
        org.json.JSONArray jSONArray10 = new org.json.JSONArray();
        jSONArray10.put(t0("year", "年份", jSONArray9));
        jSONArray10.put(t0("letter", "字母", jSONArray3));
        jSONObject8.put("5", jSONArray10);
        return jSONObject8;
    }

    /* JADX WARN: Code duplicated, block: B:79:0x00f9  */
    private java.lang.String Gd(java.lang.String str, java.lang.String str2) {
        int iIndexOf;
        java.lang.String strSubstring;
        org.json.JSONObject jSONObjectF5;
        java.lang.String str3;
        try {
            if (!str.startsWith("http")) {
                str = "https://maihaolian.com/play/" + str + ".html";
            }
            java.lang.String strZH = zH(str, null);
            if (com.github.catvod.spider.merge.SC.ee(strZH)) {
                return "";
            }
            int iIndexOf2 = strZH.indexOf("player_aaaa");
            if (iIndexOf2 < 0 || (iIndexOf = strZH.indexOf(123, iIndexOf2)) < 0) {
                strSubstring = "";
                break;
            }
            int i2 = iIndexOf;
            boolean z = false;
            char c = 0;
            int i3 = 0;
            while (true) {
                if (i2 >= strZH.length()) {
                    strSubstring = "";
                    break;
                }
                char cCharAt = strZH.charAt(i2);
                if (!z) {
                    if (cCharAt == '\"' || cCharAt == '\'') {
                        c = cCharAt;
                        z = true;
                    } else if (cCharAt != '{') {
                        if (cCharAt == '}' && (i3 = i3 - 1) == 0) {
                            strSubstring = strZH.substring(iIndexOf, i2 + 1);
                            break;
                        }
                    } else {
                        i3++;
                    }
                } else if (cCharAt == '\\') {
                    i2++;
                } else if (cCharAt == c) {
                    z = false;
                }
                i2++;
            }
            if (com.github.catvod.spider.merge.SC.ee(strSubstring) || (jSONObjectF5 = F5(strSubstring)) == null) {
                return "";
            }
            java.lang.String strOptString = jSONObjectF5.optString("url");
            java.lang.String strOptString2 = jSONObjectF5.optString("from");
            if (com.github.catvod.spider.merge.SC.ee(strOptString)) {
                return "";
            }
            if (strOptString.startsWith("http") && (strOptString.contains(".m3u8") || strOptString.contains(".mp4"))) {
                if (!G(strOptString) && yq(strOptString)) {
                    return strOptString;
                }
                return "";
            }
            if (!"JD4K".equals(strOptString2) && !"JD2K".equals(strOptString2)) {
                if (com.github.catvod.spider.merge.SC.ee(strOptString2)) {
                    java.lang.String lowerCase = str2 == null ? "" : str2.toLowerCase();
                    str3 = (lowerCase.contains("4k") || lowerCase.contains("jd")) ? "https://fgsrg.hzqingshan.com/player/mplayer.php" : "https://zzrs.mfdyvip.com/player/mplayer.php";
                }
            }
            java.lang.String strEe = ee(strOptString, str3, str);
            if (!com.github.catvod.spider.merge.SC.ee(strEe)) {
                if (!G(strEe) && yq(strEe)) {
                    return strEe;
                }
                return "";
            }
            java.lang.String[] strArr = {"https://zzrs.mfdyvip.com/player/mplayer.php", "https://fgsrg.hzqingshan.com/player/mplayer.php"};
            for (int i4 = 0; i4 < 2; i4++) {
                java.lang.String str4 = strArr[i4];
                if (!str4.equals(str3)) {
                    java.lang.String strEe2 = ee(strOptString, str4, str);
                    if (!com.github.catvod.spider.merge.SC.ee(strEe2) && !G(strEe2) && yq(strEe2)) {
                        return strEe2;
                    }
                }
            }
            return "";
        } catch (java.lang.Exception unused) {
        }
    }

    /* JADX WARN: Type inference failed for: r2v3, types: [java.util.LinkedHashMap, java.util.Map<java.lang.String, java.lang.String>] */
    private java.util.Map<java.lang.String, java.lang.String> KJ() {
        java.util.LinkedHashMap linkedHashMap = new java.util.LinkedHashMap();
        linkedHashMap.put("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1");
        linkedHashMap.put("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
        linkedHashMap.put("Accept-Language", "zh-CN,zh;q=0.9");
        java.lang.StringBuilder sb = new java.lang.StringBuilder();
        for (java.util.Map.Entry entry : this.yq.entrySet()) {
            if (sb.length() > 0) {
                sb.append("; ");
            }
            sb.append((java.lang.String) entry.getKey());
            sb.append("=");
            sb.append((java.lang.String) entry.getValue());
        }
        java.lang.String string = sb.toString();
        if (!com.github.catvod.spider.merge.SC.ee(string)) {
            linkedHashMap.put("Cookie", string);
        }
        return linkedHashMap;
    }

    private static java.lang.String M(java.lang.String str) {
        if (com.github.catvod.spider.merge.SC.ee(str)) {
            return "";
        }
        return str.startsWith("//") ? com.github.catvod.spider.merge.LL.yq("https:", str) : str.replace("&amp;", "&");
    }

    private void N(com.github.catvod.spider.merge.Y4 y4, java.util.List<java.lang.String> list, java.util.List<java.lang.String> list2) {
        java.util.ArrayList arrayList = new java.util.ArrayList();
        java.lang.String str = null;
        for (com.github.catvod.spider.merge.hs hsVar : y4) {
            java.lang.String strTrim = hsVar.Fo().trim();
            java.lang.String strN = hsVar.N("href");
            if (!com.github.catvod.spider.merge.SC.ee(strTrim) && !com.github.catvod.spider.merge.SC.ee(strN)) {
                java.util.regex.Matcher matcher = N.matcher(strN);
                if (matcher.find()) {
                    java.lang.String strGroup = matcher.group(1);
                    arrayList.add(strTrim + "$" + strGroup);
                    if (str == null) {
                        java.lang.String[] strArrSplit = strGroup.split("-");
                        if (strArrSplit.length >= 2) {
                            str = strArrSplit[1];
                        }
                    }
                }
            }
        }
        if (arrayList.isEmpty()) {
            return;
        }
        java.util.Collections.reverse(arrayList);
        list.add(G4(arrayList, "#"));
        list2.add(str);
    }

    private void Nl(okhttp3.Response response) {
        try {
            java.util.Iterator it = response.headers("set-cookie").iterator();
            while (it.hasNext()) {
                dT((java.lang.String) it.next());
            }
        } catch (java.lang.Exception unused) {
        }
    }

    private static org.json.JSONObject O(java.lang.String str, java.lang.String str2) throws org.json.JSONException {
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("type_id", str);
        jSONObject.put("type_name", str2);
        return jSONObject;
    }

    /* JADX WARN: Type inference failed for: r1v0, types: [java.util.LinkedHashMap, java.util.Map<java.lang.String, java.lang.String>] */
    private void OW() {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            for (java.util.Map.Entry entry : this.yq.entrySet()) {
                jSONObject.put((java.lang.String) entry.getKey(), entry.getValue());
            }
            com.github.catvod.spider.merge.wg.i("https://maihaolian.com", jSONObject.toString());
        } catch (java.lang.Exception unused) {
        }
    }

    private org.json.JSONArray SN() {
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        jSONArray.put(O("/label/qq", "腾讯VIP精选"));
        jSONArray.put(O("/label/bli", "B站VIP精选"));
        jSONArray.put(O("/label/youku", "优酷VIP精选"));
        jSONArray.put(O("5", "短剧"));
        jSONArray.put(O("2", "电视剧"));
        jSONArray.put(O("1", "电影"));
        jSONArray.put(O("4", "动漫"));
        jSONArray.put(O("3", "综艺"));
        return jSONArray;
    }

    private org.json.JSONArray W(java.lang.String str) throws org.json.JSONException {
        java.lang.String strM;
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        if (com.github.catvod.spider.merge.SC.ee(str)) {
            return jSONArray;
        }
        com.github.catvod.spider.merge.hB hBVarTF = com.github.catvod.spider.merge.C0183rS.tF(str, "https://maihaolian.com");
        com.github.catvod.spider.merge.Y4 y4CS = hBVarTF.cS(".search-box");
        if (y4CS.isEmpty()) {
            y4CS = hBVarTF.cS(".public-list-box");
        }
        java.util.LinkedHashSet linkedHashSet = new java.util.LinkedHashSet();
        for (com.github.catvod.spider.merge.hs hsVar : y4CS) {
            java.util.Objects.requireNonNull(hsVar);
            com.github.catvod.spider.merge.hs hsVarYq = com.github.catvod.spider.merge.AD.yq(".thumb-txt a", hsVar);
            if (hsVarYq == null) {
                hsVarYq = com.github.catvod.spider.merge.AD.yq("a", hsVar);
            }
            if (hsVarYq != null) {
                java.util.regex.Matcher matcher = SN.matcher(hsVarYq.N("href"));
                if (matcher.find()) {
                    java.lang.String strGroup = matcher.group(1);
                    if (linkedHashSet.add(strGroup)) {
                        java.lang.String strN = hsVarYq.N("title");
                        if (com.github.catvod.spider.merge.SC.ee(strN)) {
                            strN = hsVarYq.Fo().trim();
                        }
                        com.github.catvod.spider.merge.hs hsVarYq2 = com.github.catvod.spider.merge.AD.yq(".left img", hsVar);
                        if (hsVarYq2 == null) {
                            hsVarYq2 = com.github.catvod.spider.merge.AD.yq("img", hsVar);
                        }
                        if (hsVarYq2 != null) {
                            java.lang.String strN2 = hsVarYq2.N("data-src");
                            if (com.github.catvod.spider.merge.SC.ee(strN2)) {
                                strN2 = hsVarYq2.N("src");
                            }
                            strM = M(strN2);
                        } else {
                            strM = "";
                        }
                        com.github.catvod.spider.merge.hs hsVarYq3 = com.github.catvod.spider.merge.AD.yq(".public-list-prb", hsVar);
                        if (hsVarYq3 == null) {
                            hsVarYq3 = com.github.catvod.spider.merge.AD.yq(".ft2", hsVar);
                        }
                        org.json.JSONObject jSONObject = new org.json.JSONObject();
                        jSONObject.put("vod_id", strGroup);
                        jSONObject.put("vod_name", com.github.catvod.spider.merge.SC.ee(strN.trim()) ? "未知影片" : strN.trim());
                        jSONObject.put("vod_pic", strM);
                        jSONObject.put("vod_remarks", hsVarYq3 != null ? hsVarYq3.Fo().trim() : "");
                        jSONArray.put(jSONObject);
                    }
                }
            }
        }
        return jSONArray;
    }

    private void dT(java.lang.String str) {
        if (com.github.catvod.spider.merge.SC.ee(str)) {
            return;
        }
        for (java.lang.String str2 : str.split(";")) {
            java.lang.String strTrim = str2.trim();
            int iIndexOf = strTrim.indexOf(61);
            if (iIndexOf > 0) {
                this.yq.put(strTrim.substring(0, iIndexOf).trim(), strTrim.substring(iIndexOf + 1).trim());
            }
        }
    }

    private java.lang.String ee(java.lang.String str, java.lang.String str2, java.lang.String str3) {
        java.lang.String strGroup;
        java.lang.String strOptString;
        try {
            java.lang.String strSubstring = str2.substring(0, str2.lastIndexOf("/player/mplayer.php"));
            java.util.HashMap map = new java.util.HashMap();
            map.put("User-Agent", "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36");
            map.put("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
            map.put("Accept-Language", "zh-CN,zh;q=0.9");
            map.put("Referer", str3);
            java.lang.String strZH = zH(strSubstring + "/player/?url=" + com.github.catvod.spider.merge.SC.un(str), map);
            if (com.github.catvod.spider.merge.SC.ee(strZH)) {
                return "";
            }
            if (!strZH.contains("data-te") && !strZH.contains("data-token") && !strZH.contains("mplayer")) {
                return "";
            }
            java.util.regex.Matcher matcher = t0.matcher(strZH);
            if (!matcher.find()) {
                return "";
            }
            int i2 = 1;
            while (true) {
                if (i2 > matcher.groupCount()) {
                    strGroup = "";
                    break;
                }
                if (!com.github.catvod.spider.merge.SC.ee(matcher.group(i2))) {
                    strGroup = matcher.group(i2);
                    break;
                }
                i2++;
            }
            if (com.github.catvod.spider.merge.SC.ee(strGroup)) {
                return "";
            }
            java.util.HashMap map2 = new java.util.HashMap();
            map2.put("url", str);
            map2.put("token", strGroup);
            java.util.HashMap map3 = new java.util.HashMap();
            map3.put("User-Agent", "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36");
            map3.put("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
            map3.put("Accept", "application/json, text/javascript, */*; q=0.01");
            map3.put("Accept-Language", "zh-CN,zh;q=0.9");
            map3.put("Referer", strSubstring + "/player/");
            map3.put("Origin", strSubstring);
            map3.put("X-Requested-With", "XMLHttpRequest");
            java.lang.String strYq = com.github.catvod.spider.merge.Bu.KJ(str2, map2, map3).yq();
            if (com.github.catvod.spider.merge.SC.ee(strYq)) {
                return "";
            }
            org.json.JSONObject jSONObjectF5 = F5(strYq);
            if (jSONObjectF5 != null) {
                strOptString = jSONObjectF5.optString("url");
                if (com.github.catvod.spider.merge.SC.ee(strOptString) && (jSONObjectF5.opt("data") instanceof org.json.JSONObject)) {
                    strOptString = ((org.json.JSONObject) jSONObjectF5.opt("data")).optString("url");
                }
                if (com.github.catvod.spider.merge.SC.ee(strOptString) && (jSONObjectF5.opt("data") instanceof java.lang.String)) {
                    strOptString = (java.lang.String) jSONObjectF5.opt("data");
                }
            } else {
                strOptString = "";
            }
            if (!com.github.catvod.spider.merge.SC.ee(strOptString)) {
                return strOptString;
            }
            java.lang.String strTrim = strYq.trim();
            if (strTrim.startsWith("http")) {
                return strTrim;
            }
            java.util.regex.Matcher matcher2 = i.matcher(strTrim);
            return matcher2.find() ? matcher2.group(1) : strOptString;
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    private static java.lang.String g1(java.util.HashMap<java.lang.String, java.lang.String> map, java.lang.String str, java.lang.String str2) {
        if (map == null) {
            return str2;
        }
        java.lang.String str3 = map.get(str);
        return com.github.catvod.spider.merge.SC.ee(str3) ? str2 : str3;
    }

    private java.lang.String g9(java.util.Map map, java.util.Map map2) {
        try {
            okhttp3.FormBody.Builder builder = new okhttp3.FormBody.Builder();
            for (java.util.Map.Entry entry : map.entrySet()) {
                builder.add((java.lang.String) entry.getKey(), (java.lang.String) entry.getValue());
            }
            okhttp3.Request.Builder builderPost = new okhttp3.Request.Builder().url("https://maihaolian.com/captcha.php?type=verify").post(builder.build());
            for (java.util.Map.Entry entry2 : map2.entrySet()) {
                builderPost.header((java.lang.String) entry2.getKey(), (java.lang.String) entry2.getValue());
            }
            okhttp3.Response responseGc = com.github.catvod.spider.merge.Bu.Gc(builderPost.build());
            Nl(responseGc);
            java.lang.String strString = responseGc.body() == null ? "" : responseGc.body().string();
            responseGc.close();
            return strString;
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    /* JADX WARN: Code duplicated, block: B:46:0x00e8  */
    private java.lang.String i(java.lang.String str) {
        boolean z;
        java.lang.String strZH = "";
        for (int i2 = 0; i2 < 3; i2++) {
            java.lang.String strZH2 = zH(str, null);
            if (com.github.catvod.spider.merge.SC.ee(strZH2)) {
                strZH = strZH2;
            } else {
                if (!B(strZH2)) {
                    return strZH2;
                }
                java.lang.String strYq = str.startsWith("http") ? str : com.github.catvod.spider.merge.LL.yq("https://maihaolian.com", str);
                int i3 = 0;
                while (true) {
                    if (i3 >= 2) {
                        z = false;
                        break;
                    }
                    try {
                        org.json.JSONObject jSONObjectN = com.github.catvod.spider.merge.fj.N("https://maihaolian.com/captcha.php?type=code&r=" + java.lang.System.currentTimeMillis(), new java.util.HashMap(KJ()));
                        if (jSONObjectN != null) {
                            dT(jSONObjectN.optString("cookie"));
                            java.lang.String strTrim = jSONObjectN.optString("code").trim();
                            if (strTrim.length() >= 4 && strTrim.length() <= 6) {
                                for (java.lang.String str2 : n(strTrim)) {
                                    java.util.HashMap map = new java.util.HashMap();
                                    map.put("check", str2);
                                    java.util.Map<java.lang.String, java.lang.String> mapKJ = KJ();
                                    mapKJ.put("Content-Type", "application/x-www-form-urlencoded; charset=utf-8");
                                    mapKJ.put("Referer", strYq);
                                    mapKJ.put("Origin", "https://maihaolian.com");
                                    mapKJ.put("x-requested-with", "com.hiker.youtoo");
                                    java.lang.String strG9 = g9(map, mapKJ);
                                    if (!com.github.catvod.spider.merge.SC.ee(strG9) && (strG9.contains("\"code\":1") || strG9.contains("验证成功"))) {
                                        OW();
                                        z = true;
                                        break;
                                    }
                                }
                            }
                        }
                    } catch (java.lang.Exception unused) {
                    }
                    i3++;
                }
                if (z) {
                    strZH = zH(str, null);
                    if (!com.github.catvod.spider.merge.SC.ee(strZH) && !B(strZH)) {
                        return strZH;
                    }
                } else {
                    strZH = strZH2;
                }
            }
        }
        return strZH;
    }

    /* JADX WARN: Type inference failed for: r1v2, types: [java.util.HashMap, java.util.Map<java.lang.Character, java.lang.String>] */
    private static java.util.Set<java.lang.String> n(java.lang.String str) {
        java.util.LinkedHashSet<java.lang.String> linkedHashSet = new java.util.LinkedHashSet();
        linkedHashSet.add(str);
        linkedHashSet.add(str.toLowerCase());
        linkedHashSet.add(str.toUpperCase());
        for (java.util.Map.Entry entry : q.entrySet()) {
            if (str.indexOf(((java.lang.Character) entry.getKey()).charValue()) >= 0) {
                for (char c : ((java.lang.String) entry.getValue()).toCharArray()) {
                    linkedHashSet.add(str.replace(((java.lang.Character) entry.getKey()).charValue(), c));
                }
            }
        }
        java.util.LinkedHashSet linkedHashSet2 = new java.util.LinkedHashSet();
        for (java.lang.String str2 : linkedHashSet) {
            if (str2.length() == str.length()) {
                linkedHashSet2.add(str2);
            }
        }
        return linkedHashSet2;
    }

    private static int q(java.lang.String str) {
        try {
            return java.lang.Integer.parseInt(str.replaceAll("\\D.*$", "").trim());
        } catch (java.lang.Exception unused) {
            return 1;
        }
    }

    private static org.json.JSONArray s(java.lang.String[][] strArr) throws org.json.JSONException {
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        for (java.lang.String[] strArr2 : strArr) {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            jSONObject.put("n", strArr2[0]);
            jSONObject.put("v", strArr2[1]);
            jSONArray.put(jSONObject);
        }
        return jSONArray;
    }

    private static org.json.JSONObject t0(java.lang.String str, java.lang.String str2, org.json.JSONArray jSONArray) throws org.json.JSONException {
        org.json.JSONObject jSONObject = new org.json.JSONObject();
        jSONObject.put("key", str);
        jSONObject.put("name", str2);
        jSONObject.put("value", jSONArray);
        return jSONObject;
    }

    private void tF(com.github.catvod.spider.merge.Y4 y4, java.util.List<java.lang.String> list, java.util.List<java.lang.String> list2) {
        for (com.github.catvod.spider.merge.hs hsVar : y4) {
            java.lang.String strReplaceAll = hsVar.Fo().replaceAll("[#\\s]+", " ").trim().replaceAll("^[#\\s]+", "");
            java.util.regex.Matcher matcher = tF.matcher(hsVar.N("aria-label"));
            java.lang.String strGroup = matcher.find() ? matcher.group(1) : null;
            if (!com.github.catvod.spider.merge.SC.ee(strReplaceAll) && strReplaceAll.length() < 20) {
                list.add(strReplaceAll);
                list2.add(strGroup);
            }
        }
    }

    private org.json.JSONArray v(java.lang.String str) throws org.json.JSONException {
        org.json.JSONArray jSONArray = new org.json.JSONArray();
        if (com.github.catvod.spider.merge.SC.ee(str)) {
            return jSONArray;
        }
        com.github.catvod.spider.merge.hB hBVarTF = com.github.catvod.spider.merge.C0183rS.tF(str, "https://maihaolian.com");
        java.util.LinkedHashSet linkedHashSet = new java.util.LinkedHashSet();
        for (com.github.catvod.spider.merge.hs hsVar : hBVarTF.cS("a.public-list-exp")) {
            java.util.regex.Matcher matcher = SN.matcher(hsVar.N("href"));
            if (matcher.find()) {
                java.lang.String strGroup = matcher.group(1);
                if (linkedHashSet.add(strGroup)) {
                    com.github.catvod.spider.merge.hs hsVarYq = com.github.catvod.spider.merge.AD.yq("img", hsVar);
                    java.lang.String strN = hsVar.N("title");
                    if (com.github.catvod.spider.merge.SC.ee(strN) && hsVarYq != null) {
                        strN = hsVarYq.N("alt");
                    }
                    com.github.catvod.spider.merge.hs hsVarYq2 = com.github.catvod.spider.merge.AD.yq(".ft2", hsVar);
                    if (hsVarYq2 == null) {
                        hsVarYq2 = com.github.catvod.spider.merge.AD.yq(".public-list-prb", hsVar);
                    }
                    com.github.catvod.spider.merge.Y4 y4CS = hsVar.cS(".public-prt");
                    org.json.JSONObject jSONObject = new org.json.JSONObject();
                    jSONObject.put("vod_id", strGroup);
                    jSONObject.put("vod_name", com.github.catvod.spider.merge.SC.ee(strN.trim()) ? "未知影片" : strN.trim());
                    jSONObject.put("vod_pic", hsVarYq == null ? "" : M(hsVarYq.N("data-src")));
                    jSONObject.put("vod_remarks", hsVarYq2 == null ? "" : hsVarYq2.Fo().trim());
                    jSONObject.put("vod_year", y4CS.size() > 1 ? y4CS.get(1).Fo().trim() : "");
                    jSONArray.put(jSONObject);
                }
            }
        }
        return jSONArray;
    }

    /* JADX WARN: Type inference failed for: r8v2, types: [java.util.LinkedHashMap, java.util.Map, java.util.Map<java.lang.String, java.lang.String>] */
    private java.lang.String v3(java.lang.String str, java.lang.String str2) {
        java.lang.String strSubstring;
        java.lang.String[] strArrSplit = str.split("-");
        if (strArrSplit.length < 3) {
            return "";
        }
        java.lang.String str3 = strArrSplit[0];
        java.lang.String str4 = strArrSplit[strArrSplit.length - 1];
        try {
            ?? r8 = KJ;
            java.lang.String strDetailContent = (java.lang.String) r8.get(str3);
            if (com.github.catvod.spider.merge.SC.ee(strDetailContent)) {
                if (r8.size() > 30) {
                    r8.clear();
                }
                java.util.ArrayList arrayList = new java.util.ArrayList();
                arrayList.add(str3);
                strDetailContent = detailContent(arrayList);
                r8.put(str3, strDetailContent);
            }
            org.json.JSONArray jSONArrayOptJSONArray = new org.json.JSONObject(strDetailContent).optJSONArray("list");
            if (jSONArrayOptJSONArray != null && jSONArrayOptJSONArray.length() != 0) {
                for (java.lang.String str5 : jSONArrayOptJSONArray.getJSONObject(0).optString("vod_play_url").split("\\$\\$\\$")) {
                    java.lang.String[] strArrSplit2 = str5.split("#");
                    int length = strArrSplit2.length;
                    int i2 = 0;
                    while (true) {
                        if (i2 >= length) {
                            strSubstring = "";
                            break;
                        }
                        java.lang.String str6 = strArrSplit2[i2];
                        int iIndexOf = str6.indexOf(36);
                        if (iIndexOf >= 0) {
                            strSubstring = str6.substring(iIndexOf + 1);
                            java.lang.String[] strArrSplit3 = strSubstring.split("-");
                            if (strArrSplit3.length >= 3 && str4.equals(strArrSplit3[strArrSplit3.length - 1])) {
                                break;
                            }
                        }
                        i2++;
                    }
                    if (!com.github.catvod.spider.merge.SC.ee(strSubstring) && !strSubstring.equals(str)) {
                        java.lang.String strGd = Gd(strSubstring, str2);
                        if (!com.github.catvod.spider.merge.SC.ee(strGd)) {
                            return strGd;
                        }
                    }
                }
            }
        } catch (java.lang.Exception unused) {
        }
        return "";
    }

    /* JADX WARN: Type inference failed for: r6v2, types: [java.util.HashMap, java.util.Map<java.lang.String, java.lang.Long>] */
    private java.lang.String xa(java.lang.String str, int i2, java.lang.String str2, java.lang.String str3) {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            jSONObject.put("parse", i2);
            if (i2 == 0 && str2.contains(".m3u8")) {
                jSONObject.put("url", com.github.catvod.spider.merge.Aj.G(str2));
            } else {
                jSONObject.put("url", str2);
            }
            if (!com.github.catvod.spider.merge.SC.ee(str3)) {
                org.json.JSONObject jSONObject2 = new org.json.JSONObject();
                jSONObject2.put("User-Agent", str3);
                jSONObject.put("header", jSONObject2);
            }
            if (i2 == 0) {
                jSONObject.put("danmaku", com.github.catvod.spider.merge.pq.M(str2));
            }
            java.lang.String string = jSONObject.toString();
            Gc.put(str, string);
            M.put(str, java.lang.Long.valueOf(java.lang.System.currentTimeMillis()));
            return string;
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    private boolean yq(java.lang.String str) {
        if (str.contains(".mp4")) {
            return true;
        }
        java.lang.String strZH = zH(str, null);
        return !com.github.catvod.spider.merge.SC.ee(strZH) && strZH.contains("#EXTM3U");
    }

    private java.lang.String zH(java.lang.String str, java.util.Map<java.lang.String, java.lang.String> map) {
        try {
            if (!str.startsWith("http")) {
                str = "https://maihaolian.com" + str;
            }
            okhttp3.Request.Builder builderUrl = new okhttp3.Request.Builder().url(str);
            for (java.util.Map.Entry entry : ((java.util.LinkedHashMap) KJ()).entrySet()) {
                builderUrl.header((java.lang.String) entry.getKey(), (java.lang.String) entry.getValue());
            }
            if (map != null) {
                for (java.util.Map.Entry<java.lang.String, java.lang.String> entry2 : map.entrySet()) {
                    builderUrl.header(entry2.getKey(), entry2.getValue());
                }
            }
            okhttp3.Response responseGc = com.github.catvod.spider.merge.Bu.Gc(builderUrl.build());
            Nl(responseGc);
            int iCode = responseGc.code();
            java.lang.String strString = responseGc.body() == null ? "" : responseGc.body().string();
            responseGc.close();
            return iCode == 200 ? strString : "";
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    public java.lang.String categoryContent(java.lang.String str, java.lang.String str2, boolean z, java.util.HashMap<java.lang.String, java.lang.String> map) {
        try {
            java.lang.String str3 = com.github.catvod.spider.merge.SC.ee(str2) ? "1" : str2;
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            if (str.startsWith("/label")) {
                org.json.JSONArray jSONArrayV = v(i(str + "/page/" + str3 + ".html"));
                int iQ = q(str3);
                int i2 = jSONArrayV.length() < 24 ? iQ : iQ + 2;
                jSONObject.put("list", jSONArrayV);
                jSONObject.put("page", iQ);
                jSONObject.put("pagecount", i2);
                jSONObject.put("limit", 24);
                jSONObject.put("total", i2 * 24);
                return jSONObject.toString();
            }
            java.lang.String strG1 = g1(map, "type", str);
            java.lang.String strG2 = g1(map, "class", "");
            java.lang.String strG3 = g1(map, "area", "");
            java.lang.String strG4 = g1(map, "lang", "");
            java.lang.String strG5 = g1(map, "letter", "");
            java.lang.String strG6 = g1(map, "orderBy", "");
            java.lang.String strG7 = g1(map, "year", "");
            java.lang.StringBuilder sb = new java.lang.StringBuilder();
            try {
                sb.append("/cupfox-list/");
                sb.append(strG1);
                sb.append("-");
                sb.append(strG3);
                sb.append("--");
                sb.append(strG2);
                sb.append("-");
                sb.append(strG4);
                sb.append("-");
                sb.append(strG5);
                sb.append("-");
                sb.append(strG6);
                sb.append("--");
                sb.append(str3);
                sb.append("---");
                sb.append(strG7);
                sb.append(".html");
                java.lang.String strI = i(sb.toString());
                int iQ2 = q(str3);
                java.util.regex.Matcher matcher = zH.matcher(strI);
                int iQ3 = matcher.find() ? q(matcher.group(1)) : 1;
                jSONObject.put("list", v(strI));
                jSONObject.put("page", iQ2);
                jSONObject.put("pagecount", iQ3);
                jSONObject.put("limit", 36);
                jSONObject.put("total", 9999);
                return jSONObject.toString();
            } catch (java.lang.Exception unused) {
                return "";
            }
        } catch (java.lang.Exception unused2) {
            return "";
        }
    }

    /* JADX WARN: Code duplicated, block: B:120:0x022e A[SYNTHETIC] */
    /* JADX WARN: Code duplicated, block: B:125:0x021e A[SYNTHETIC] */
    /* JADX WARN: Code duplicated, block: B:126:0x0204 A[SYNTHETIC] */
    /* JADX WARN: Code duplicated, block: B:60:0x01c5  */
    /* JADX WARN: Code duplicated, block: B:61:0x01c6 A[Catch: Exception -> 0x0306, TryCatch #2 {Exception -> 0x0306, blocks: (B:36:0x0121, B:37:0x0137, B:39:0x013d, B:40:0x0147, B:42:0x014d, B:43:0x015b, B:44:0x016d, B:46:0x0173, B:49:0x0186, B:51:0x018c, B:53:0x0196, B:55:0x01a0, B:76:0x022e, B:61:0x01c6, B:63:0x01cc, B:65:0x01d6, B:67:0x01f1, B:69:0x01f7, B:71:0x0201, B:72:0x0204, B:75:0x0222, B:56:0x01bb, B:77:0x0236, B:78:0x0248, B:80:0x024e, B:82:0x0254, B:84:0x025c, B:88:0x026c, B:94:0x029f, B:91:0x028d, B:93:0x029c, B:87:0x0264, B:95:0x02a2, B:97:0x02ac, B:99:0x02b2, B:100:0x02bd), top: B:112:0x0121 }] */
    /* JADX WARN: Code duplicated, block: B:66:0x01f0  */
    /* JADX WARN: Code duplicated, block: B:69:0x01f7 A[Catch: Exception -> 0x0306, TryCatch #2 {Exception -> 0x0306, blocks: (B:36:0x0121, B:37:0x0137, B:39:0x013d, B:40:0x0147, B:42:0x014d, B:43:0x015b, B:44:0x016d, B:46:0x0173, B:49:0x0186, B:51:0x018c, B:53:0x0196, B:55:0x01a0, B:76:0x022e, B:61:0x01c6, B:63:0x01cc, B:65:0x01d6, B:67:0x01f1, B:69:0x01f7, B:71:0x0201, B:72:0x0204, B:75:0x0222, B:56:0x01bb, B:77:0x0236, B:78:0x0248, B:80:0x024e, B:82:0x0254, B:84:0x025c, B:88:0x026c, B:94:0x029f, B:91:0x028d, B:93:0x029c, B:87:0x0264, B:95:0x02a2, B:97:0x02ac, B:99:0x02b2, B:100:0x02bd), top: B:112:0x0121 }] */
    /* JADX WARN: Code duplicated, block: B:71:0x0201 A[Catch: Exception -> 0x0306, LOOP:4: B:67:0x01f1->B:71:0x0201, LOOP_END, TryCatch #2 {Exception -> 0x0306, blocks: (B:36:0x0121, B:37:0x0137, B:39:0x013d, B:40:0x0147, B:42:0x014d, B:43:0x015b, B:44:0x016d, B:46:0x0173, B:49:0x0186, B:51:0x018c, B:53:0x0196, B:55:0x01a0, B:76:0x022e, B:61:0x01c6, B:63:0x01cc, B:65:0x01d6, B:67:0x01f1, B:69:0x01f7, B:71:0x0201, B:72:0x0204, B:75:0x0222, B:56:0x01bb, B:77:0x0236, B:78:0x0248, B:80:0x024e, B:82:0x0254, B:84:0x025c, B:88:0x026c, B:94:0x029f, B:91:0x028d, B:93:0x029c, B:87:0x0264, B:95:0x02a2, B:97:0x02ac, B:99:0x02b2, B:100:0x02bd), top: B:112:0x0121 }] */
    /* JADX WARN: Code duplicated, block: B:75:0x0222 A[Catch: Exception -> 0x0306, TryCatch #2 {Exception -> 0x0306, blocks: (B:36:0x0121, B:37:0x0137, B:39:0x013d, B:40:0x0147, B:42:0x014d, B:43:0x015b, B:44:0x016d, B:46:0x0173, B:49:0x0186, B:51:0x018c, B:53:0x0196, B:55:0x01a0, B:76:0x022e, B:61:0x01c6, B:63:0x01cc, B:65:0x01d6, B:67:0x01f1, B:69:0x01f7, B:71:0x0201, B:72:0x0204, B:75:0x0222, B:56:0x01bb, B:77:0x0236, B:78:0x0248, B:80:0x024e, B:82:0x0254, B:84:0x025c, B:88:0x026c, B:94:0x029f, B:91:0x028d, B:93:0x029c, B:87:0x0264, B:95:0x02a2, B:97:0x02ac, B:99:0x02b2, B:100:0x02bd), top: B:112:0x0121 }] */
    public java.lang.String detailContent(java.util.List<java.lang.String> list) {
        org.json.JSONObject jSONObject;
        org.json.JSONObject jSONObject2;
        java.lang.String str;
        java.util.ArrayList arrayList;
        boolean z;
        int i2;
        org.json.JSONObject jSONObject3 = new org.json.JSONObject();
        try {
            jSONObject3.put("list", new org.json.JSONArray());
            java.lang.String strTrim = list.get(0).split(",")[0].trim();
            java.lang.String strI = i("/detail/" + strTrim + ".html");
            if (com.github.catvod.spider.merge.SC.ee(strI)) {
                return jSONObject3.toString();
            }
            com.github.catvod.spider.merge.hB hBVarTF = com.github.catvod.spider.merge.C0183rS.tF(strI, "https://maihaolian.com");
            java.util.Objects.requireNonNull(hBVarTF);
            com.github.catvod.spider.merge.hs hsVarYq = com.github.catvod.spider.merge.AD.yq("h3.slide-info-title", hBVarTF);
            com.github.catvod.spider.merge.hs hsVarYq2 = com.github.catvod.spider.merge.AD.yq("img.lazy", hBVarTF);
            com.github.catvod.spider.merge.Y4 y4CS = hBVarTF.cS(".detail-info .slide-info");
            com.github.catvod.spider.merge.hs hsVarYq3 = com.github.catvod.spider.merge.AD.yq("#height_limit", hBVarTF);
            java.lang.String strTrim2 = hsVarYq == null ? "" : hsVarYq.Fo().trim();
            java.lang.String strM = hsVarYq2 == null ? "" : M(hsVarYq2.N("data-src"));
            java.lang.String strTrim3 = y4CS.size() > 2 ? y4CS.get(2).Fo().replaceAll("演员[：:]\\s*", "").trim() : "";
            java.lang.String strTrim4 = y4CS.size() > 4 ? y4CS.get(4).Fo().replaceAll("连载\\s*[：:]\\s*", "").trim() : "";
            java.lang.String strTrim5 = hsVarYq3 == null ? "" : hsVarYq3.Fo().trim();
            java.util.ArrayList arrayList2 = new java.util.ArrayList();
            java.util.ArrayList arrayList3 = new java.util.ArrayList();
            tF(hBVarTF.cS(".anthology-tab .swiper-slide:not(.swiper-slide-duplicate)"), arrayList2, arrayList3);
            if (arrayList2.isEmpty()) {
                tF(hBVarTF.cS(".anthology-tab .swiper-slide"), arrayList2, arrayList3);
            }
            if (arrayList2.isEmpty()) {
                arrayList2.add("默认线路");
                arrayList3.add(null);
            }
            java.util.ArrayList arrayList4 = new java.util.ArrayList();
            java.util.ArrayList arrayList5 = new java.util.ArrayList();
            java.util.Iterator<com.github.catvod.spider.merge.hs> it = hBVarTF.cS(".anthology-list-box").iterator();
            while (true) {
                jSONObject2 = jSONObject3;
                if (!it.hasNext()) {
                    break;
                }
                try {
                    N(it.next().cS("a"), arrayList4, arrayList5);
                    it = it;
                    jSONObject3 = jSONObject2;
                } catch (java.lang.Exception unused) {
                    jSONObject = jSONObject2;
                }
                jSONObject = jSONObject2;
                return jSONObject.toString();
            }
            if (arrayList4.isEmpty()) {
                java.util.Iterator<com.github.catvod.spider.merge.hs> it2 = hBVarTF.cS(".anthology-list-box ul, .anthology-list-box .list").iterator();
                while (it2.hasNext()) {
                    N(it2.next().cS("a"), arrayList4, arrayList5);
                }
            }
            java.util.ArrayList arrayList6 = new java.util.ArrayList();
            java.util.ArrayList arrayList7 = new java.util.ArrayList();
            java.util.HashSet hashSet = new java.util.HashSet();
            int i3 = 0;
            while (i3 < arrayList3.size()) {
                java.lang.String str2 = (java.lang.String) arrayList3.get(i3);
                boolean z2 = true;
                if (com.github.catvod.spider.merge.SC.ee(str2)) {
                    str = strTrim5;
                    arrayList = arrayList3;
                } else {
                    str = strTrim5;
                    arrayList = arrayList3;
                    int i4 = 0;
                    while (true) {
                        if (i4 < arrayList5.size()) {
                            if (!hashSet.contains(java.lang.Integer.valueOf(i4)) && str2.equals(arrayList5.get(i4))) {
                                arrayList6.add((java.lang.String) arrayList2.get(i3));
                                arrayList7.add((java.lang.String) arrayList4.get(i4));
                                hashSet.add(java.lang.Integer.valueOf(i4));
                                z = true;
                                break;
                            }
                            i4++;
                        }
                    }
                    if (!z) {
                        if (i3 < arrayList4.size() || hashSet.contains(java.lang.Integer.valueOf(i3))) {
                            i2 = 0;
                            while (true) {
                                if (i2 >= arrayList4.size()) {
                                    z2 = false;
                                    break;
                                }
                                if (!hashSet.contains(java.lang.Integer.valueOf(i2))) {
                                    arrayList6.add((java.lang.String) arrayList2.get(i3));
                                    arrayList7.add((java.lang.String) arrayList4.get(i2));
                                    hashSet.add(java.lang.Integer.valueOf(i2));
                                    break;
                                }
                                i2++;
                            }
                            if (!z2) {
                                arrayList6.add((java.lang.String) arrayList2.get(i3));
                                arrayList7.add("");
                            }
                        } else {
                            arrayList6.add((java.lang.String) arrayList2.get(i3));
                            arrayList7.add((java.lang.String) arrayList4.get(i3));
                            hashSet.add(java.lang.Integer.valueOf(i3));
                        }
                    }
                    i3++;
                    arrayList3 = arrayList;
                    strTrim5 = str;
                }
                z = false;
                if (!z) {
                    if (i3 < arrayList4.size()) {
                        i2 = 0;
                        while (true) {
                            if (i2 >= arrayList4.size()) {
                                z2 = false;
                                break;
                            }
                            if (!hashSet.contains(java.lang.Integer.valueOf(i2))) {
                                arrayList6.add((java.lang.String) arrayList2.get(i3));
                                arrayList7.add((java.lang.String) arrayList4.get(i2));
                                hashSet.add(java.lang.Integer.valueOf(i2));
                                break;
                            }
                            i2++;
                        }
                        if (!z2) {
                            arrayList6.add((java.lang.String) arrayList2.get(i3));
                            arrayList7.add("");
                        }
                    } else {
                        i2 = 0;
                        while (true) {
                            if (i2 >= arrayList4.size()) {
                                z2 = false;
                                break;
                            }
                            if (!hashSet.contains(java.lang.Integer.valueOf(i2))) {
                                arrayList6.add((java.lang.String) arrayList2.get(i3));
                                arrayList7.add((java.lang.String) arrayList4.get(i2));
                                hashSet.add(java.lang.Integer.valueOf(i2));
                                break;
                            }
                            i2++;
                        }
                        if (!z2) {
                            arrayList6.add((java.lang.String) arrayList2.get(i3));
                            arrayList7.add("");
                        }
                    }
                }
                i3++;
                arrayList3 = arrayList;
                strTrim5 = str;
            }
            java.lang.String str3 = strTrim5;
            java.util.LinkedHashSet linkedHashSet = new java.util.LinkedHashSet();
            java.util.ArrayList arrayList8 = new java.util.ArrayList();
            java.util.ArrayList arrayList9 = new java.util.ArrayList();
            int i5 = 0;
            while (i5 < arrayList6.size()) {
                java.lang.String str4 = i5 < arrayList7.size() ? (java.lang.String) arrayList7.get(i5) : "";
                if (linkedHashSet.add(((java.lang.String) arrayList6.get(i5)) + "\u0001" + (com.github.catvod.spider.merge.SC.ee(str4) ? 0 : str4.split("#", -1).length))) {
                    arrayList8.add((java.lang.String) arrayList6.get(i5));
                    if (i5 < arrayList7.size()) {
                        arrayList9.add(str4);
                    }
                }
                i5++;
            }
            while (arrayList8.size() > arrayList9.size() && !arrayList9.isEmpty()) {
                arrayList9.add((java.lang.String) arrayList9.get(0));
            }
            org.json.JSONObject jSONObject4 = new org.json.JSONObject();
            jSONObject4.put("vod_id", strTrim);
            jSONObject4.put("vod_name", strTrim2);
            jSONObject4.put("vod_pic", strM);
            jSONObject4.put("vod_actor", strTrim3);
            jSONObject4.put("vod_remarks", strTrim4);
            jSONObject4.put("vod_content", str3);
            jSONObject4.put("vod_play_from", G4(arrayList8, "$$$"));
            jSONObject4.put("vod_play_url", G4(arrayList9, "$$$"));
            jSONObject = jSONObject2;
            try {
                jSONObject.getJSONArray("list").put(jSONObject4);
                return jSONObject.toString();
            } catch (java.lang.Exception unused2) {
            }
        } catch (java.lang.Exception unused3) {
            jSONObject = jSONObject3;
        }
    }

    public java.lang.String homeContent(boolean z) {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            jSONObject.put("class", SN());
            jSONObject.put("filters", Gc());
            return jSONObject.toString();
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    public java.lang.String homeVideoContent() {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            jSONObject.put("list", v(i("/")));
            return jSONObject.toString();
        } catch (java.lang.Exception unused) {
            return "";
        }
    }

    public void init(android.content.Context context, java.lang.String str) {
        try {
            java.lang.String strTF = com.github.catvod.spider.merge.wg.tF("https://maihaolian.com");
            if (com.github.catvod.spider.merge.SC.ee(strTF)) {
                return;
            }
            org.json.JSONObject jSONObject = new org.json.JSONObject(strTF);
            java.util.Iterator<java.lang.String> itKeys = jSONObject.keys();
            while (itKeys.hasNext()) {
                java.lang.String next = itKeys.next();
                this.yq.put(next, jSONObject.optString(next));
            }
        } catch (java.lang.Exception unused) {
        }
    }

    public boolean isVideoFormat(java.lang.String str) {
        return false;
    }

    public boolean manualVideoCheck() {
        return false;
    }

    /* JADX WARN: Type inference failed for: r1v1, types: [java.util.LinkedHashMap, java.util.Map<java.lang.String, java.lang.String>] */
    /* JADX WARN: Type inference failed for: r2v0, types: [java.util.HashMap, java.util.Map<java.lang.String, java.lang.Long>] */
    public java.lang.String playerContent(java.lang.String str, java.lang.String str2, java.util.List<java.lang.String> list) {
        com.github.catvod.spider.ProxyOrigin.getan();
        com.github.catvod.spider.merge.C0096d.G(true);
        java.lang.String str3 = str + "_" + str2;
        java.lang.String str4 = (java.lang.String) Gc.get(str3);
        java.lang.Long l = (java.lang.Long) M.get(str3);
        if (!com.github.catvod.spider.merge.SC.ee(str4) && l != null && java.lang.System.currentTimeMillis() - l.longValue() < 90000) {
            return str4;
        }
        java.lang.String strN = str2.startsWith("http") ? str2 : com.github.catvod.spider.merge.V.N("https://maihaolian.com/play/", str2, ".html");
        try {
            java.lang.String strGd = Gd(str2, str);
            if (com.github.catvod.spider.merge.SC.ee(strGd)) {
                strGd = v3(str2, str);
            }
            return com.github.catvod.spider.merge.SC.ee(strGd) ? xa(str3, 1, strN, null) : xa(str3, 0, strGd, "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1");
        } catch (java.lang.Exception unused) {
            return xa(str3, 1, strN, null);
        }
    }

    public java.lang.String searchContent(java.lang.String str, boolean z) {
        return searchContent(str, z, "1");
    }

    public java.lang.String searchContent(java.lang.String str, boolean z, java.lang.String str2) {
        try {
            org.json.JSONObject jSONObject = new org.json.JSONObject();
            if (q(str2) >= 2) {
                jSONObject.put("list", new org.json.JSONArray());
                jSONObject.put("pagecount", 1);
                return jSONObject.toString();
            }
            if (!com.github.catvod.spider.merge.SC.ee(str) && str.contains("%")) {
                try {
                    str = java.net.URLDecoder.decode(str, "UTF-8");
                } catch (java.lang.Exception unused) {
                }
            }
            org.json.JSONArray jSONArrayW = W(i("/cupfox-search/-------------.html?wd=" + com.github.catvod.spider.merge.SC.un(str)));
            jSONObject.put("list", jSONArrayW);
            jSONObject.put("page", q(str2));
            jSONObject.put("pagecount", 1);
            jSONObject.put("limit", 36);
            jSONObject.put("total", jSONArrayW.length());
            return jSONObject.toString();
        } catch (java.lang.Exception unused2) {
            return "";
        }
    }
}
