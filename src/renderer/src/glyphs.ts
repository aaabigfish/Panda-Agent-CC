// PDF 里的文字有时不是普通字符，而是字形对应的特殊码位。这里把它们还原成普通字符。

/**
 * CJK 部首补充区（U+2E80–2EF3）各码位对应的常用汉字，按码位顺序排列，取自 Unicode 的 EquivalentUnifiedIdeograph 属性
 * （⺀ 和未分配的 U+2E9A 没有对应字，保持原样）。
 * macOS 生成的 PDF 会把 长 门 车 见 马 风 这些常用字写成这一区的部首码位。
 */
const RADICALS_SUPPLEMENT = [...'⺀厂乛乚乙亻冂𠘨刀刂卜㔾小小兀尣尢𡯂巳幺彑彐忄心扌攵⺚旡日月歺母民氵氺灬爫爫丬牛犭王𤴔目示礻𥫗糹纟罓罒㓁冗𦉫羊𦍌𦍋耂肀聿肉𦥑艹艹艹虎衤覀西见角𧢲讠贝𧾷车辶辶辶邑钅長镸长门𨸏阝雨青韦页风飞食𩙿飠饣𩠐马骨鬼鱼鸟卤麦黄黾斉齐歯齿竜龙龜亀龟']

/**
 * 把部首码位（⼀ ⻓）和连字（ﬁ）还原成普通字符，否则搜索、引用都对不上。
 * 康熙部首区（U+2F00–2FD5）和连字用 NFKC 就能还原；部首补充区 NFKC 不管，只能查表。
 */
export const restoreGlyphs = (text: string) =>
  text
    .replace(/[\u2e80-\u2ef3]/g, (c) => RADICALS_SUPPLEMENT[c.charCodeAt(0) - 0x2e80])
    .replace(/[\u2f00-\u2fdf\ufb00-\ufb06]/g, (c) => c.normalize('NFKC'))
