import { DICTIONARIES, fold, type Category, type Group, type LocalRules } from './rules.js';
import { compactKey, compactView, normalizedView, visibleView, type View } from './view.js';

export interface Match {
  start: number;
  end: number;
  category: Category;
  rule: string;
  key: string;
  quote?: boolean;
  url?: boolean;
  continuation?: boolean;
  escapeDepth?: number;
}
type Emit = (start: number, end: number, category: Category, rule: string, quote?: boolean) => void;
type Rule = readonly [Category, string, RegExp];
const identifiers: Rule[] = [
  ['asin', 'asin', /(?<![a-z0-9])b[ \t_-]*0(?:[ \t_-]*[a-z0-9]){8}(?![a-z0-9])/gi],
  ['shipment', 'fba', /(?<![a-z0-9])f[ \t-]*b[ \t-]*a[ \t-]*(?=[a-z0-9-]{0,16}\d)[a-z0-9](?:-?[a-z0-9]){4,19}(?![a-z0-9])/gi],
  ['shipment', 'fba-grouped', /(?<![a-z0-9])fba[ \t-]*(?=[a-z0-9 \t-]{0,22}\d)(?:[a-z0-9]{1,5}[ \t-]+){1,8}[a-z0-9]{2,10}(?![a-z0-9])/gi],
  ['shipment', 'fba-letters', /(?<![a-zA-Z0-9])FBA[A-Z]{7,17}(?![a-zA-Z0-9])/g],
  ['sku', 'fnsku', /(?<![a-z0-9])x00[a-z0-9]{7}(?![a-z0-9])/gi],
  ['shipment', 'wfb', /(?<!\d)\d{6,12}[ -]*w[ -]*f[ -]*b(?![a-z0-9])/gi],
  ['sku', 'numbered-sku', /(?<![a-z0-9])(?:fnsku|msku|sku)\d{3,}[a-z0-9_-]*(?![a-z0-9])/gi],
  ['sku', 'sku-prefix', /(?<![a-z0-9])(?:fnsku|msku|sku)[_-][a-z0-9][a-z0-9._-]{1,63}[a-z0-9]/gi],
  ['phone', 'mobile', /(?<!\d)(?:(?:\+|00)?86[ .-]*)?1[ .-]*[3-9](?:[ .()-]*\d){9}(?!\d)/g],
  ['phone', 'international', /\+(?!86[ -])\d{1,3}[ -]?(?:\(\d{2,4}\)[ -]?)?(?:\d[ -]?){6,12}\d(?!\d)/g],
  ['email', 'email', /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,128}[ \t]*@[ \t]*[a-z0-9-]{1,63}(?:[ \t]*\.[ \t]*[a-z0-9-]{1,63})+(?![a-z0-9-])/gi],
  ['wechat', 'wechat-id', /(?<![a-z0-9])wxid[_-][a-z0-9_-]{3,64}/gi],
  ['credential', 'bearer', /(?<![a-z0-9])(?:Bearer|Basic)[ \t]+([a-z0-9._~+/%=-]{1,}|\p{Script=Han}{2,32})/giu],
  ['credential', 'key-prefix', /(?:sk-(?:proj-|ant-)?[a-z0-9_-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9_]{10,}|github_pat_[a-z0-9_]{10,}|xox[baprs]-[a-z0-9-]{8,}|eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{4,})/gi],
  ['credential', 'webhook', /https?:\/\/(?:hooks\.(?:slack|zapier)\.com\/|(?:open\.)?(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/|qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/|oapi\.dingtalk\.com\/robot\/|[a-z0-9.-]+\/(?:api\/)?(?:webhooks?|qr[-_]?login|qrcode|qr)\/)[a-z0-9._~+/?&%#=:-]+/gi],
  ['internal', 'private-host', /(?<![a-z0-9.-])(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|(?:[a-z0-9-]{1,63}\.)+(?:internal|intranet|local|lan|corp)|(?:admin|erp|mes|oa|payroll|staff|intranet|internal|backoffice)\.[a-z0-9.-]+\.[a-z]{2,})(?![a-z0-9.-])(?::\d{1,5})?(?:[/?#][a-z0-9._~+/?&%#=:@-]*)?/gi],
  ['internal', 'local-path', /(?:obsidian:\/\/|file:\/\/\/|\/Users\/|\/home\/|[a-z]:\\Users\\)[^\s<>"'\x60|,，。;；)\]]+/gi],
  ['author', 'signature', /小[Pp](?:出海日记|出海|同学)?|(?<![a-z])xiao[ _-]*p(?![a-z])/gi],
  ['factory', 'packaging-factory', /双[ -]*利(?:包装(?:材料|制品|科技)?(?:有限责任公司|有限公司|工厂|厂)?|工厂)?/g],
  ['product', 'product-features', /(?:(?:蓝|红|黑|白|银|绿)(?:色|款|版)?|陶瓷|搪瓷|不锈钢|加厚|带架|带盖|不粘|双耳|大号|小号|复古|椭圆|深口|条纹|波点|\d{1,3}(?:\.\d{1,2})?(?:英寸|[寸吋"])){1,6}(?:烤鸡盘|烤肉盘|烘焙烤盘|烤盘|烤鸡架)|烤鸡盘|(?:blue|ceramic|enamel|oval)(?:[ -](?:blue|ceramic|large|oval|enamel|chicken)){0,4}[ -]roasting[ -]pan/gi],
  ['notice', 'internal-notice', /(?:仅供内部(?:使用|参考|传阅)?|不得外传|请勿外传|内部机密|internal use only)/gi],
];

const fields: Array<[Category, string]> = [
  ['credential', '(?:api|webhook)[ _-]?(?:keys?|secrets?|tokens?)|(?:access|refresh|session|auth|id|bot|webhook|qr|private|client|signing|app|secret)[ _-]?(?:token|key|secret|password)|tokens?|secrets?|credentials?|pass(?:word|wd|code|phrase)s?|session[ _-]?id|authorization|webhook(?:[ _-]?url)?|qr[ _-]?(?:code|ticket)|bearer[ _-]?token|私钥|签名密钥|密[钥鑰]|口令|密码|令牌|二维码(?:口令|密钥|凭证|链接|票据|参数)?|扫码(?:码|凭证|口令|链接|令牌|票据)|登录凭证'],
  ['internal', '(?:内部|内网)(?:系统)?(?:域名|网址|地址|入口|链接|系统)|(?:内部)?后台(?:域名|地址|网址|入口|链接)?|erp[ _-]?(?:url|域名|地址)'],
  ['wechat', '微信(?:号|ID|账号)?|微[信讯]号|加微(?:信)?|(?:wechat|weixin)(?:[ _-]?id)?|v信|[vw]x(?:号|id)?'],
  ['phone', '手机号?码?|联系电话|电话|联系方式|mobile|phone(?:[ _-]?number)?|tel'],
  ['email', '邮箱|邮件地址|e[ _-]?mail'],
  ['asin', 'asin|子asin|父asin'],
  ['shipment', '报关(?:单|货件)?(?:号|编号|号码|单号)|报关单|货件(?:单号|编号|号|id)|运输单号|运单号|物流(?:单)?号|提单号|箱单号|追踪号|shipment[ _-]?(?:id|no|number)|tracking[ _-]?(?:id|no|number)|customs[ _-]?(?:id|no|number)'],
  ['sku', '(?:seller[ _-]?)?sku|fnsku|msku|货号|款号|料号|商品编码|产品编码|内部编码'],
  ['store', '店铺(?:名称|名|号)?|店名|卖家(?:名称|账号|名|ID)|seller[ _-]?(?:name|id)|(?:store|shop)(?:[ _-]?name)?'],
  ['brand', '品牌(?:名称|名)?|商标名|牌子|brand(?:[ _-]?name)?'],
  ['product', '品名|产品(?:名称|名)|商品(?:名称|名)|自有(?:商品|产品|单品)(?:名称|名)?|主推(?:产品|单品)(?:名称|名)?|product[ _-]?(?:title|name)'],
  ['competitor', '竞品(?:名称|名|asin)?|competitor(?:[ _-]?asin)?'],
  ['factory', '工厂(?:名(?:称)?|称呼)|厂名|factory(?:[ _-]?name)?'],
  ['client', '客户(?:公司(?:名称|全称|名)?|单位|姓名|名称|名|全称)?|采购方|甲方|(?:customer|client)(?:[ _-]?name)?'],
  ['supplier', '供应商(?:公司(?:名称|全称|名)?|名称|名|全称)?|供货商|乙方|(?:supplier|vendor)(?:[ _-]?name)?'],
  ['worker', '联系人|工人(?:姓名|名字|实名|名单)?|员工(?:姓名|名字|实名|名单|编号|工号)?|工号|操作员|报工人|对接人|师傅|姓名|(?:worker|employee|staff)(?:[ _-]?(?:name|id))?'],
  ['sourceAuthor', '原(?:文)?作者|来源作者|转载作者|(?:source|original)[ _-]?author'],
  ['author', '作者(?:姓名|本名|署名)?|签名|真实姓名|本人姓名|我的名字|署名|笔名|我叫|本人名叫|author(?:[ _-]?(?:name|alias))?|real[ _-]?name'],
  ['wage', '(?:工厂|报工|加工|工序|出厂)单价|计件(?:工资|单价|价格|价|工价|费|报酬)?|工价|工钱|工时费|日薪|月薪|底薪|工资(?:明细|合计|总额)?|薪资|实发(?:工资)?|应发(?:工资)?|实领(?:工资)?|实付工资|应付工资|到手工资|奖金|加班费|时薪|薪酬|salary|wages?|payroll|piece[ _-]?(?:price|rate)|unit[ _-]?wage'],
];
// Literal, bounded field labels only. Values are parsed independently of the label.
const labelPatterns = fields.map(([c, keys]) => [c, new RegExp('^(?:' + keys + ')$', 'i')] as const);
const labelRE = new RegExp('(?<![a-z0-9])(?:' + fields.map(f => f[1]).join('|') + ')(?![a-z])', 'gi');
export function fieldCategory(label: string): Category | undefined {
  return labelPatterns.find(([, re]) => re.test(label))?.[0];
}
const amount = /(?:(?:[¥$]|人民币|RMB)[ \t]*)?(?:\d+(?:,\d{3})*(?:\.\d+)?(?:[ \t]*[千百万](?!事))?|[零〇一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟萬点]{1,18}(?=元|圆|块|分|角))(?:[ \t]*(?:元整?|圆整?|块钱?|分钱?|角钱?|RMB|CNY|¥)(?:[ \t]*[/每][ \t]*(?:件|个|只|套|米|张|天|时|小时|公斤|箱|片))?)?/i;
const placeholder = /^\[(?:自有单品|竞品|商品编码|店铺|品牌|客户|员工|供应商|工厂|敏感词)[A-Z甲乙丙丁戊己庚辛壬癸]+\]$|^\[(?:来源作者|货件号|工资|内部地址|手机号|邮箱|微信号|凭据|内部标记)已脱敏\]$/;
export const isAlias = (s: string) => placeholder.test(s) || s === 'xiaop' || s === 'https://redacted.invalid/';
// A literal pseudonym or a product alias is still sensitive when it is a password.
export const maskedValue = (s: string, category: Category) => category === 'credential'
  ? s === '[凭据已脱敏]' || s === 'https://redacted.invalid/' : isAlias(s);
const CLOSED = /^(?:\[(?:[^\]\r\n]{1,24})\]|xiaop(?![a-z0-9_-])|https:\/\/redacted\.invalid\/(?=$|[\s"'<>),\]*\x60，。；、]))/i;
const structural = new Set(['user', 'system', 'codex', 'gemini', 'unknown', '未知', '未知作者', '匿名', '无', 'null', 'true', 'false']);

function contextFields(text: string, emit: Emit) {
  for (const m of text.matchAll(labelRE)) {
    const label = m[0], category = fieldCategory(label)!;
    const after = m.index + label.length;
    const tail = text.slice(after, after + 1024);
    const box = /[【\[]/.test(text[m.index - 1] || '') ? tail.match(/^[】\]][ \t]*[:=]?[ \t]*/) : undefined;
    const join = box || tail.match(/^(?:["'”’\x60]|[*_]{1,2})?[ \t]*(?:[:=]|(?:为|是|叫做|叫作|叫|约为?|达|有个|有)[ \t]*[:=]?)[ \t]*(?:[*\x60]{1,3})?[ \t]*/);
    const soft = tail.match(/^[ \t]+(?:[*\x60]{1,3})?/);
    const english = /^[a-z]/i.test(label);
    const glue = join || (english && tail.match(/^[ \t]+(?:is|was)[ \t]+/i)) || soft;
    const implicit = /^(?:我叫|加微|微信号|[vw]x号|工人|员工|工号|员工编号|师傅|客户|供应商|店铺名|品牌名|我司|计件|工资|工价|工钱|工时费|月薪|时薪|日薪|薪资|实发|应发|实领|实付工资|应付工资|到手工资|口令|密码|货件号|运单号|报关单号|款号|料号|货号)$/i.test(label);
    if (!glue && !implicit && !/^["'“‘「『《]/.test(tail)) continue;
    let start = after + (glue?.[0].length || 0);
    const first = text[start];
    const closing: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '「': '」', '『': '』', '《': '》' };
    const close = closing[first];
    if (close) start++;
    // The label lookahead stays bounded; a quoted value can be much longer.
    let value = text.slice(start);
    if (!value || /^(?:[\s}\],;|<>]|\{|\x60)/.test(value)) continue;
    const marker = value.match(CLOSED)?.[0];
    if (marker && (!join ? isAlias(marker) : maskedValue(marker, category)) && (category !== 'credential' || !/^[a-z0-9_+=/-]/i.test(value.slice(marker.length)))) continue;
    if (value[0] === '[' && !close) {
      // JSON arrays are handled token by token by the structural scanner.
      if (/^\[\s*(?:["'{[]|\d+(?:\s*,|\s*\]))/.test(value) && /["']\s*:\s*$/.test(text.slice(after, start))) continue;
      const bracket = value.match(/^\[([^\]]+)\]([a-z0-9_+=/-]*)/i);
      const flow = join && value.match(/^\[((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\]"'[{}])*)\](?![a-z0-9_+=/-])/i);
      if (flow && (flow[1].includes(',') || /^\s*["']/.test(flow[1]))) {
        // Simple YAML flow lists keep their item count, spacing and scalar types.
        for (const item of flow[1].matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'|[^,'"]+/g)) {
          const token = item[0].trim();
          const quoted = /^(['"]).*\1$/.test(token);
          const data = quoted ? token.slice(1, -1) : token;
          if (!data || maskedValue(data, category)) continue;
          const at = start + 1 + item.index + item[0].indexOf(token) + Number(quoted);
          emit(at, at + data.length, category, 'flow-list', !quoted);
        }
        continue;
      }
      if (bracket && ['credential', 'wechat', 'sku', 'shipment', 'author', 'sourceAuthor', 'worker', 'client', 'supplier'].includes(category)) {
        emit(start, start + bracket[0].length, category, 'field');
      }
      continue;
    }
    let quotedEnd = close ? value.indexOf(close) : -1;
    while (quotedEnd > 0 && value[quotedEnd - 1] === '\\' && value[quotedEnd - 2] !== '\\') {
      quotedEnd = value.indexOf(close, quotedEnd + 1);
    }
    const quoted = quotedEnd >= 0;
    if (quoted) value = value.slice(0, quotedEnd);
    if (!value || maskedValue(value, category)) continue;
    let token: string | undefined;
    if (category === 'wage') {
      const match = amount.exec(value.slice(0, 48));
      if (!match || match.index > 12 || /[，,。;|：:\[\]]/.test(value.slice(0, match.index)) ||
          priceTerms.test(value.slice(0, match.index)) || nonMoney(value, match.index, match[0])) continue;
      start += match.index;
      token = match[0];
    } else if (category === 'phone' || category === 'email' || category === 'asin') {
      // The format rules cover obfuscation. Explicit structured fields also cover
      // landline numbers, masked/nonstandard account IDs and ten-digit book ASINs.
      token = category === 'phone' ? value.match(/^\+?[\d(][\d() -]{4,24}\d/)?.[0]
        : category === 'email' ? value.match(/^[\w.%+-]+@[\w.-]+/)?.[0]
        : value.match(/^[a-z0-9]{10}(?![a-z0-9])/i)?.[0];
    } else if (category === 'internal') {
      token = value.match(/^(?:https?:\/\/)?[a-z0-9][a-z0-9._-]*\.[a-z0-9-]+(?::\d+)?(?:[/?#][a-z0-9._~+/?&%#=:@-]*)?/i)?.[0];
    } else if (category === 'credential') {
      token = quoted ? value : (value.match(/^https?:\/\/[^\s"'<>|,;，。；、！）)\]}\x60]+/i) ||
        value.match(/^(?:(?:Bearer|Basic)[ \t]+)?[^\s"'<>|,;，。；、！）)\]}\x60&]+/i))?.[0];
      if (token && !quoted && join && /^(?:密码|口令|pass(?:phrase|word))$/i.test(label)) {
        // Unquoted passphrases may contain spaces, even in a YAML scalar.
        const words = value.match(/^[^\s"'<>|,;，。；、！）)\]}\x60&]+(?:[ \t]+(?![^ \t:=,;]{1,48}[ \t]*[:=])[^\s"'<>|,;，。；、！）)\]}\x60&]+)*/)?.[0];
        if (words) token = words;
      }
      if (!quoted && token && /\*{1,3}$/.test(token) && text.slice(Math.max(0, start - 100), start).includes('*')) token = token.replace(/\*{1,3}$/, '');
      if (!join && !implicit && !quoted && !/^authorization$/i.test(label) && !/^[a-z0-9_./+%-]{5,}/i.test(token || '')) continue;
    } else if (category === 'wechat') {
      token = value.match(/^@?[a-z0-9][-_a-z0-9.]{2,63}/i)?.[0] ||
        (join ? value.match(/^[\p{Script=Han}]{1,10}[-_a-z0-9]{3,64}/iu)?.[0] : undefined);
      if (!join && (token?.length || 0) < 5) continue;
    } else if (category === 'worker' && /(?:工号|编号|id)$/i.test(label)) {
      token = value.match(/^[a-z0-9][a-z0-9_-]{1,40}/i)?.[0];
    } else if (category === 'sku' || category === 'shipment') {
      token = quoted ? value : value.match(/^[a-z0-9][a-z0-9_./-]{1,100}/i)?.[0];
      if (!join && !/\d|[-_]/.test(token || '')) continue;
    } else if (quoted) {
      token = value;
    } else if (category === 'worker' || category === 'author' || category === 'sourceAuthor') {
      token = value.match(/^(?:[\p{Script=Han}·]{2,5}?(?=的|在|按|[上这下当本]个?[周月]|今天|每|说|负责|计件|工资|工价|工钱|月薪|日薪|时薪|实发|实付|拿到|拿了|到手|[^\p{Script=Han}]|$)|[a-z][\w.-]{1,48}(?:[ \t][a-z][\w.-]{1,36}){0,2})/iu)?.[0];
      if (!glue && category === 'worker' && (!/^[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张孔曹严华金魏陶姜谢邹苏潘葛范彭马方董梁杜阮胡唐罗郭林刘黄徐毛高肖邓曾叶余邱袁冉夏任包顾熊赖蔡钟程卢宋贺丁尹傅姚戴田汪石廖谭邵龙龚]/.test(value) || /^(?:姓名|工资|计件|工价|今天|管理|收入|数量|培训|薪资|报工|工作|考勤)/.test(value))) continue;
    } else {
      token = value.match(/^[a-z0-9][a-z0-9&_.+-]{0,40}(?: [a-z0-9][a-z0-9&_.+-]{0,40}){1,5}/i)?.[0] ||
        value.match(/^[\p{L}0-9&_.+-]{2,64}?(?=有限(?:责任)?公司|的|[，,。;；：:、\s"'<>|）)\]}\x60]|$)(?:有限(?:责任)?公司)?/u)?.[0];
      if (!join && !soft && !/(?:公司|工厂|厂|集团|店)$/.test(token || '') && !/名$/.test(label)) continue;
    }
    // English prose such as "a store can sell", "token counts" and
    // "price per token" does not declare a field. Explicit keys still win.
    if (token && !join && category !== 'credential' && fieldCategory(token.trim())) continue;
    if (token && english && glue === soft && !join) {
      if (/^(?:a|an|the|can|will|was|are|and|or|for|is|that|how|has|by|on|name|with|from|in|to|of|at|per|prices?|fees?|codes?|counts?|numbers?|details?|length|limit|budget|usage|awareness|recognition|strategy|experience|engagement|settings?|required|generation|management|example|information|available|should|must|costs?|limits?|access|supports?|sell[s]?)(?:\s|$)/i.test(token)) continue;
    }
    if (!token || maskedValue(token, category) ||
        (category !== 'credential' && (structural.has(token.toLowerCase()) || /^[*•x]{3,}$/i.test(token)))) continue;
    const jsonNumber = !close && tail.startsWith('"') && /^-?\d+(?:\.\d+)?$/.test(token);
    emit(start, start + token.length, category, 'field', jsonNumber);
    if (category === 'wage' && !quoted) {
      // A list of rates shares one explicit payroll label. Stop when the
      // next item starts another field or a normal prose sentence.
      let end = start + token.length;
      while (end < text.length) {
        const rest = text.slice(end, end + 64);
        const separator = rest.match(/^[ \t]*(?:、|,|和|与|及|以及|至|到|~|-)[ \t]*/)?.[0];
        if (!separator) break;
        const next = amount.exec(rest.slice(separator.length));
        if (!next || next.index !== 0 || nonMoney(rest, separator.length, next[0])) break;
        const at = end + separator.length;
        end = at + next[0].length;
        emit(at, end, 'wage', 'wage-list');
      }
    }
  }
}

const tableCategory = (s: string) => fieldCategory(s.replace(/[*'"\x60]/g, '').replace(/[(（].*$/, '').trim()
  .replace(/^(?:(?:\d{4}年)?\d{1,2}月|当月|本月|上月|本周|本日|当日|本次|累计|实际|合计)/, ''));
export interface TableState { columns?: (Category | undefined)[]; delimiter?: string }
function csvCells(text: string) {
  const result: string[] = [];
  let start = 0, quote = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quote = !quote;
    else if (!quote && text[i] === ',') { result.push(text.slice(start, i)); start = i + 1; }
  }
  result.push(text.slice(start));
  return result;
}
function tableFields(text: string, state: TableState, emit: Emit) {
  const whitespace = state.delimiter === ' ' || (/(?:姓名|员工|工人|工号|操作员|worker|employee)\S* +/i.test(text)
    && /工资|实发|单价|工价|计件|salary|wages?/i.test(text));
  const separator = text.includes('|') ? '|' : text.includes('\t') ? '\t' : whitespace && text.includes(' ') ? ' ' : text.includes(',') ? ',' : '';
  if (state.delimiter !== separator) state.columns = undefined;
  state.delimiter = separator;
  if (!separator || (separator === ',' && !state.columns && !/工资|工人|单价|姓名|薪|员工|客户|供应商|手机|款号|sku|asin|token|phone|email|customer|worker|employee|salary|wage|password/i.test(text))) return;
  const cells = separator === '|' ? text.split(/(?<!\\)\|/) : separator === ',' ? csvCells(text) :
    separator === ' ' ? text.trim().split(/ +/) : text.split('\t');
  if (cells.length < 2) { state.columns = undefined; return; }
  if (cells.every(cell => !cell.trim() || /^:?-{2,}:?$/.test(cell.trim()))) return;
  const header = cells.map(tableCategory);
  if (header.some(Boolean)) {
    const factory = header.some(c => c === 'worker' || c === 'wage') || /工序|报工|计件|工号/.test(text);
    state.columns = header.map((c, i) => c || (factory && /单价|工资|薪资|金额|实发|合计|工钱/.test(cells[i]) ? 'wage' : undefined));
    return;
  }
  if (state.columns?.length !== cells.length) { state.columns = undefined; return; }
  let offset = 0;
  cells.forEach((cell, i) => {
    if (separator === ' ') {
      while (text[offset] === ' ') offset++;
    }
    const category = state.columns![i];
    const data = cell.trim().replace(/^[*'"\x60]+|[*'"\x60]+$/g, '');
    if (category && data && !maskedValue(data, category) && !/^(?:无|-+|合计|小计|未知)$/.test(data)) {
      const start = offset + cell.indexOf(data);
      if (category === 'wage') {
        for (const m of data.matchAll(new RegExp(amount, 'gi'))) emit(start + m.index, start + m.index + m[0].length, category, 'table');
      } else emit(start, start + data.length, category, 'table');
    }
    offset += cell.length + 1;
  });
}

const surname = '[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张孔曹严华金魏陶姜谢邹苏潘葛范彭马方董梁杜阮胡唐罗郭林刘黄徐毛高肖邓曾叶余邱袁冉夏任包顾熊赖蔡钟程卢宋贺丁尹傅姚戴田汪石廖谭邵龙龚贾]';
const personName = '(?:[小老]' + surname + '|' + surname + '[\\p{Script=Han}·]{1,3}?)';
const person = new RegExp(personName + '(?=来报工|的|在|按|[上这下当本]个?[周月]|今天|每|说|请|到场|负责|计件|工资|工价|工钱|月薪|日薪|时薪|实付|实发|发工资|领工资|拿了|拿到|到手|[^\\p{Script=Han}]|$)', 'uy');
function people(text: string, emit: Emit) {
  for (const match of text.matchAll(/(?:客户|供应商|工人|员工|操作员|联系人|师傅|我是|本人名叫|我叫)(?:姓名|名字|实名|名单)?[ \t:=]*/g)) {
    const category = /^客户/.test(match[0]) ? 'client' : /^供应商/.test(match[0]) ? 'supplier'
      : /^(我是|本人名叫|我叫)/.test(match[0]) ? 'author' : 'worker';
    let i = match.index + match[0].length;
    while (i < text.length) {
      person.lastIndex = i;
      const name = person.exec(text)?.[0];
      if (!name || /^(?:客户|高级|高端|单价|员工|工人|任意|公司|价格|商品|订单)|(?:公司|集团|工厂|团队)$/.test(name)) break;
      emit(i, i + name.length, category, 'payee');
      i += name.length;
      const delim = text.slice(i, i + 20).match(/^(?:[ \t]*[、,和与][ \t]*|[ \t]+)/)?.[0];
      if (!delim) break;
      i += delim.length;
    }
  }
}

// A colloquial payslip often says "本月到手", or puts the payment before
// the word "工资". Keep the evidence local to this sentence. In particular
// do not redact a retail quote merely because the same paragraph mentions staff.
const month = '(?:[上这下当本]个?[周月]|今天|当日|今日|[0-9]{1,2}月份?)';
const namedPay = new RegExp('(?:^|[\\s,:，、;|]|车间里?|工厂里?|员工|工人|师傅|给)(' +
  personName + ')(?=的?(?:在(?:车间|工厂|厂里))?' + month +
  '(?:的|实际|一共|共|总共|实发|计了\\d+件[,，]?)?(?:拿了|拿到|到手|领了|领到|工钱|工资|实付|实发|结了))', 'gu');
const paidTo = new RegExp('(?:给|发给|结给)[ \\t]*(' + personName +
  ')(?:发了?|结了?|付了?|打了?)?[ \\t]*(' + amount.source + ')(?=[ \\t]*(?:工资|薪水|工钱|计件费|加班费))', 'giu');
const wageTerms = /工人(?!节|培训|教育)|员工(?!价|福利价|折扣|培训|教育|优惠)|姓名[:：]|工资|薪资|(?<!员)工价|计件|报工|工序|工钱|日薪|月薪|时薪|实发|实领|出勤|工号/;
const priceTerms = /售价|标价|报价|零售|促销|商品价|客单价|出货价|运费|客户付款|顾客|买家|折后|优惠|成交价|订单|买了|采购|特卖|员工价|培训费/;
const allAmounts = new RegExp(amount.source, 'gi');
function nonMoney(text: string, at: number, value: string) {
  return /\d$/.test(value) && /^[ \t]*(?:[%％]|[年月日天个件次份页项种条人名笔篇周台箱套张票款]|单(?!价)|小时|分钟|公里)/.test(text.slice(at + value.length, at + value.length + 10));
}
const payTerms = /(?:单价|每(?:小时|件|只|张|天|套|个|片)|按件|工钱|加工费|提成|绩效(?:工资|奖金)?|津贴|补贴|全勤奖|实付|应付|实领|拿了|拿到|领了|领到|到手|结了)[ \t:为=按约有]*$/;
function payroll(text: string, emit: Emit) {
  if (!wageTerms.test(text) && !/拿了|拿到|领了|领到|到手|结了/.test(text)) return;
  for (const entry of text.matchAll(/[^。！？；;|\n]+/g)) {
    const sentence = entry[0];
    const role = wageTerms.test(sentence);
    let named = false;
    for (const hit of sentence.matchAll(namedPay)) {
      const at = entry.index + hit.index + hit[0].length - hit[1].length;
      emit(at, at + hit[1].length, 'worker', 'payee');
      named = true;
    }
    for (const hit of sentence.matchAll(paidTo)) {
      const at = entry.index + hit.index + hit[0].indexOf(hit[1]);
      const start = entry.index + hit.index + hit[0].length - hit[2].length;
      emit(at, at + hit[1].length, 'worker', 'payee');
      emit(start, start + hit[2].length, 'wage', 'paid-to');
    }
    if (!role && !named && !/(?:工厂|车间|厂里).{0,10}(?:拿了|拿到|到手|领了|领到)/.test(sentence)) continue;
    for (const hit of sentence.matchAll(allAmounts)) {
      if (nonMoney(sentence, hit.index, hit[0])) continue;
      const prefix = sentence.slice(Math.max(0, hit.index - 48), hit.index);
      if (!payTerms.test(prefix) || priceTerms.test(prefix.split(/[,，]/).pop()!)) continue;
      if (/(?:客户|订单|买家|顾客|平台)[^，,]{0,6}(?:实付|应付|到手)[ \t:=]*$/.test(prefix)) continue;
      const start = entry.index + hit.index;
      emit(start, start + hit[0].length, 'wage', 'pay-context');
    }
  }
}

const contextual: Rule[] = [
  ['credential', 'cookie-header', /^(?:set-)?cookie:[ \t]*([^\r\n]+)/gi],
  ['shipment', 'fba-labelled', /\bfba[ \t]*(?:[:=]|号|单号|货件号)[ \t]*([a-z0-9][a-z0-9_-]{4,30})/gi],
  ['asin', 'attached-asin', /asin(b0[a-z0-9]{8})(?![a-z0-9])/gi],
  ['wechat', 'wechat-inline', /(?:微信(?:号|ID|账号)?|加微信|微讯号|[vw]x号)([a-z0-9][a-z0-9_-]{3,63})/gi],
  ['worker', 'payee', new RegExp('(?:工资|工钱|计件费|奖金)(?:发|结)?给[ \\t]*(' + personName + ')(?=[ \\t:]*[¥$]?\\d)', 'gu')],
  ['worker', 'payee', new RegExp('(?:^|[\\s,:，、;|]|车间里?|工厂里?|工资给|工钱给)(' + personName +
    ')(?=[ \\t]*的?(?:[上这下当本]个?[周月]|当日|今日|[0-9]{1,2}月份?)?(?:的|[：:]\\s*)?(?:计件|工价|工资|工钱|实发|应发|薪资|月薪|日薪|时薪|实领))', 'gu')],
  ['wage', 'piecework', /(?:工人(?!节|培训|教育)|(?<!员)工价|报工|计件|工资|加工费|每个工序|每只工钱|每件工钱)[^\n,。|;\[\]]{0,15}?([¥$]?\d+(?:\.\d+)?[ \t]*(?:元|角|分|块)(?:[/每](?:件|只|个|套|片|张|米|时|小时))?)/g],
  ['supplier', 'company', /(?:供应商|供货商)(?:是|为|叫)?([\p{Script=Han}a-z0-9]{2,22}?(?:工厂|加工厂|公司|集团))(?=给|说|发|将|提供|报价|生产|的|[^\p{Script=Han}]|$)/giu],
  ['client', 'company', /(?:^|[\s,:，、;|"'（(]|来自|供货给|客户|发给|卖给|下单给|供应商|合作方|合作的)([\p{Script=Han}a-z0-9]{2,36}(?:\([\p{Script=Han}a-z0-9 ]{1,18}\)[\p{Script=Han}a-z0-9]{0,18})?(?:有限责任公司|股份有限公司|有限公司))/giu],
  ['product', 'owned-product', /(?:我(?:们|家|的|们的)?(?:自有|自营|在卖|主推|卖的|家的)?|自家|自有)(?:的)?(?:这款|那款|一款|主推的|新品)?(?:产品|商品|单品|款式)?[ 「“《]([\p{Script=Han}a-z0-9+-]{2,24})[」”》]/giu],
  ['credential', 'query-secret', /[?&#](?:key|auth|sig|signature|code|ticket|token|access_token|x-amz-(?:credential|signature|security-token))=([a-z0-9._~+/%=-]{3,})/gi],
  ['credential', 'web-credentials', /https?:\/\/([^/\s@]{1,128}:[^/\s@]{1,128})@/gi],
];

function dictionaryMatcher(rules: LocalRules) {
  const keys = new Map<string, Category>();
  for (const group of Object.keys(DICTIONARIES) as Group[]) {
    for (const word of rules[group] || []) {
      const key = compactKey(word);
      if (key && !keys.has(key)) keys.set(key, DICTIONARIES[group]);
    }
  }
  if (!keys.size) return null;
  const pattern = new RegExp([...keys.keys()].sort((a, b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|'), 'giu');
  return (base: View, emit: Emit) => {
    const view = compactView(base);
    for (const m of view.text.matchAll(pattern)) {
      const category = keys.get(fold(m[0]));
      const prefix = view.text.slice(Math.max(0, m.index - 40), m.index);
      const opening = prefix.lastIndexOf('[');
      if (opening > prefix.lastIndexOf(']')) {
        const end = view.text.slice(m.index, m.index + 40).indexOf(']');
        if (end >= 0 && isAlias(prefix.slice(opening) + view.text.slice(m.index, m.index + end + 1))) continue;
      }
      if (category) emit(view.start(m.index), view.end(m.index + m[0].length), category, 'dictionary');
    }
  };
}
export function createDetector(rules: LocalRules) {
  const dictionary = dictionaryMatcher(rules);
  return (raw: string, table: TableState): Match[] => {
    const matches: Match[] = [];
    const view = normalizedView(raw);
    // Always include the *raw* query value, even when decoded %20, %26, or
    // %3B looks like a delimiter. Never decode/rewrite unrelated parameters.
    if (/[?&#]/.test(raw)) {
      for (const match of raw.matchAll(/[?&#](?:amp;)?([a-z0-9_.%-]{1,96})=([^\s"'<>|&#;,，。；、）)\]\x60]+)/gi)) {
        const key = normalizedView(match[1]).text;
        if (fieldCategory(key) !== 'credential' &&
            !/^(?:key|auth|sig|signature|code|ticket|x-amz-(?:credential|signature|security-token))$/i.test(key)) continue;
        const suffix = match[2].match(/\*{1,3}$/)?.[0];
        const trim = suffix && raw.slice(Math.max(0, match.index - 1024), match.index).includes(suffix) ? suffix.length : 0;
        const token = trim ? match[2].slice(0, -trim) : match[2];
        const decoded = normalizedView(token).text;
        if (!token || maskedValue(decoded, 'credential') || token.startsWith('[')) continue;
        const end = match.index + match[0].length - trim;
        matches.push({ start: end - token.length, end, key: decoded, category: 'credential', rule: 'query-value' });
      }
    }
    const inspect = (v: View, visible = false) => {
      const text = v.text;
      const emit: Emit = (a, b, category, rule, quote) => {
        if (a < 0 || b <= a || b > text.length) return;
        const original = text.slice(a, b);
        if (maskedValue(original, category) || (original === 'https' && text.startsWith('https://redacted.invalid/', a))) return;
        const left = text.slice(Math.max(0, a - 40), a);
        if (category === 'asin' && /(?:竞品|竞争对手|competitor)(?:\s*(?:asin|编号|id|是|为))?[\s:=#“"'\x60*-]*$/i.test(left)) category = 'competitor';
        if (category === 'client' && /(?:供应商|供货商|乙方)(?:是|为|叫)?[\s:=“"']*$/.test(left)) category = 'supplier';
        const start = v.start(a);
        let end = v.end(b);
        if (category === 'credential' && rule === 'field' && /^%(?:25)*(?:20|26|3b|2c|0[ad9])/i.test(raw.slice(end, end + 16))) {
          end += raw.slice(end).match(/^[^\s"'<>|&#;,，。；、）)\]\x60*]*/)?.[0].length || 0;
        }
        matches.push({ start, end, category, rule, key: compactKey(original), quote });
      };
      for (const [category, rule, pattern] of [...identifiers, ...contextual]) {
        for (const m of text.matchAll(pattern)) {
          // npm package coordinates use an at sign but have no mail domain.
          if (rule === 'email' && /@\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|next|dev|canary)(?:[.-]?\d+)?)?$/i.test(m[0])) continue;
          if (rule === 'bearer' && /^basic\b/i.test(m[0]) && !/authorization\s*[:=]\s*$/i.test(text.slice(Math.max(0, m.index - 30), m.index))
            && !/[0-9+/=]/.test(m[1]) && m[1].length < 16) continue;
          if (rule === 'fba-grouped') {
            const groups = m[0].slice(3).split(/[ \t-]+/).filter(Boolean);
            if (groups.join('').length < 6 || groups.some(part => /^[a-z]{2,}$/.test(part)) ||
                /^(?:fees?|costs?|units?|sales?|price|total|rates?|orders?|stock)$/i.test(groups[0])) continue;
          }
          if (rule === 'piecework' && priceTerms.test(m[0])) continue;
          let value = m[1] || m[0];
          if (rule === 'company') {
            value = value.replace(/^(?:(?:[\p{Script=Han}]{0,10}?(?:发货给|提交给|发给|报价给|来自|对接|合作方|供货给|卖给|下单给))|(?:(?:客户|供应商|采购方|供货商)(?:是|为|叫)?))(?=[\p{Script=Han}a-z0-9]{2})/iu, '');
          }
          const a = m.index + m[0].lastIndexOf(value);
          emit(a, a + value.length, category, rule);
        }
      }
      contextFields(text, emit);
      people(text, emit);
      payroll(text, emit);
      if (!visible) tableFields(text, table, emit);
      dictionary?.(v, (a, b, cat, rule) => {
        if (cat === 'internal') {
          const protocol = raw.slice(Math.max(0, a - 8), a).match(/https?:\/\/$/i)?.[0];
          if (protocol) {
            a -= protocol.length;
            b += raw.slice(b).match(/^(?::\d{1,5})?(?:[/?#][^\s<>"'\x60|*，。；、,;)\]]*)?/)![0].length;
          }
        }
        matches.push({ start: a, end: b, category: cat, rule, key: compactKey(normalizedView(raw.slice(a, b)).text) });
      });
    };
    inspect(view);
    if (view.text.includes('<')) {
      const visible = visibleView(view);
      if (visible !== view) inspect(visible, true);
    }
    return matches;
  };
}
