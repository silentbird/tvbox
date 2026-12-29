// 简中接口里仍使用外文或容易混淆的俱乐部名。精确匹配，避免把二队、青年队并入一队。
const names: Record<string, string> = {
  monza: '蒙扎', como: '科莫', 'sv 07 elversberg': '埃弗斯堡', 'paris fc': '巴黎FC',
  'rayo vallecano': '巴列卡诺', 'racing santander': '桑坦德竞技', elche: '埃尔切', brest: '布雷斯特',
  sassuolo: '萨索洛', frosinone: '弗罗西诺内', 'sc paderborn 07': '帕德博恩',
  'al wehdat': '阿尔维达', 'al jazeera': '阿尔贾兹拉', 'al buqa\'a': '巴卡', 'al ramtha': '拉姆萨',
  'shabab al urdon': '约旦青年', 'al salt': '萨尔特', 'al hussein': '侯赛因', 'al faisaly': '费萨里',
  'al ettifaq': '达曼协作', 'al feiha': '费哈', 'al-kholood': '阿尔科鲁德', 'al hazm': '哈森姆',
  'al taawoun': '布赖代合作', 'abha club': '艾卜哈', 'al fateh': '哈萨征服', 'neom sc': '新未来城',
  'al riyadh sc': '利雅得体育', diriyah: '德拉伊耶', 'al shabab riyadh': '利雅得青年',
  qadisiya: '卡迪西亚', 'al khaleej club': '塞哈特海湾', 'al hilal': '利雅得新月',
  'auckland fc': '奥克兰FC', 'macarthur fc': '麦克阿瑟FC', 'sydney fc': '悉尼FC',
  'kheybar khorramabad': '霍拉马巴德海巴尔', albukiryah: '布凯里耶', 'al-najma': '阿尔纳吉马',
  'egypt telecom': '埃及电信', 'el entag el harby': '军工生产', 'mes shahr-e babak': '沙赫尔巴巴克铜业',
  'tractor fc': '大不里士拖拉机', 'cr temouchent': '特穆切特', 'usm alger': '阿尔及尔联合',
  'jkt tanzania': '坦桑尼亚国民军', 'mashujaa fc': '马舒贾', 'ms dimona': '迪莫纳',
  'maccabi ironi ashdod': '阿什杜德马卡比', 'maccabi asa tel aviv': '特拉维夫大学马卡比',
  'sc kiryat gat': '基里亚特盖特', 'bnot netanya': '内坦亚', 'maccabi holon': '霍隆马卡比',
  'maccabi kishronot hadera': '哈代拉马卡比', "hapoel ra'anana": '拉阿纳纳工人',
  'coruxo fc': '科鲁索', 'cd basconia': '巴斯科尼亚', 'atlético/go youth': '戈亚尼亚竞技青年队',
  'brasiliense youth': '巴西利亚人青年队', 'es setif': '塞蒂夫', 'ms kafr qasim': '卡法尔卡瑟姆',
  'hapoel rishon lezion': '里雄莱锡安工人', 'new benghazi fc': '新班加西', 'hilal benghazi': '班加西新月',
  'al ahly sc': '开罗国民', 'al ittehad': '亚历山大港联合', 'el qanah fc': '苏伊士运河', petrojet: '佩特捷德',
  'al-akhdoud': '阿科多', 'al oruba': '欧鲁巴', 'sharjah sc': '沙迦', 'al dhafra': '迪哈夫拉',
  'al jabalain': '查巴垒', 'ajman club': '阿治曼', necaxa: '内卡萨', 'atlético morelia': '莫雷利亚',
  'club tijuana': '蒂华纳', puebla: '普埃布拉', 'real madrid castilla': '皇家马德里卡斯蒂亚',
  'betis deportivo': '皇家贝蒂斯B队', 'real sociedad b': '皇家社会B队', 'tenerife b': '特内里费B队',
};

export function footballName(name: string): string | undefined {
  const key = name.toLowerCase().trim();
  const base = key.replace(/ \(w\)$/, '');
  if (!Object.hasOwn(names, base)) return undefined;
  return names[base] + (base === key ? '' : '女足');
}
