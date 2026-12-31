// Conservative, dependency-free validation for inline static dock icons.
export const MAX_SVG_BYTES = 64 * 1024;

const ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'title', 'desc', 'use',
]);
const DRAWABLE = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use']);
const ATTRS = new Set((
  'xmlns xmlns:xlink version viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points transform ' +
  'fill fill-rule fill-opacity color stroke stroke-width stroke-miterlimit stroke-linecap stroke-linejoin stroke-dasharray ' +
  'stroke-dashoffset stroke-opacity opacity offset stop-color stop-opacity gradientUnits gradientTransform ' +
  'spreadMethod clip-path clip-rule id class style href xlink:href preserveAspectRatio display visibility ' +
  'clipPathUnits role focusable'
).split(/\s+/));
const STYLE_PROPS = new Set(('color fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity stop-color stop-opacity clip-path clip-rule display visibility').split(/\s+/));
export function validateDockSvg(svg) {
  if (typeof svg !== 'string' || !svg.trim()) return 'SVG 必须是非空字符串';
  if (Buffer.byteLength(svg, 'utf8') > MAX_SVG_BYTES) return `SVG 不能超过 ${MAX_SVG_BYTES} 字节`;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(svg)) return 'SVG 含非法 XML 控制字符';
  // XML declarations and ordinary comments are inert and accepted by the desktop renderer.
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(svg)) return 'SVG 不允许 DTD、实体或 CDATA';
  const source = svg.replace(/^\s*<\?xml\s+version\s*=\s*(['"])1\.[01]\1(?:\s+encoding\s*=\s*(['"])UTF-8\2)?(?:\s+standalone\s*=\s*(['"])(?:yes|no)\3)?\s*\?>/i, '');
  if (/<\?xml|<\?/i.test(source)) return 'SVG 只允许开头的标准 XML 声明';
  const comments = source.match(/<!--[\s\S]*?-->/g) || [];
  if (comments.some((comment) => comment.slice(4, -3).includes('--'))) return 'SVG 注释格式非法';
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, '');
  if (withoutComments.includes('<!--') || withoutComments.includes('-->')) return 'SVG 注释格式非法';
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i.test(withoutComments)) return 'SVG 含非法实体引用';
  const tokens = withoutComments.match(/<[^>]*>|[^<]+/g) || [];
  if (tokens.join('') !== withoutComments) return 'SVG XML 结构非法';
  const stack = [];
  const ids = new Map();
  const refs = [];
  let rootSeen = false;
  let drawable = false;
  let hasXlinkDeclaration = false;
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      if (token.includes('&') && /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-f]+;)/i.test(token)) return 'SVG 含非法实体引用';
      if (!stack.length && token.trim()) return 'SVG 根元素格式非法';
      continue;
    }
    if (token.startsWith('</')) {
      const m = token.match(/^<\/([\w:.-]+)\s*>$/);
      if (!m || stack.pop() !== m[1]) return 'SVG XML 标签未正确闭合';
      continue;
    }
    const m = token.match(/^<([\w:.-]+)([\s\S]*?)(\/?)>$/);
    if (!m) return 'SVG XML 标签格式非法';
    const [, tag, tail, selfClose] = m;
    if (!ELEMENTS.has(tag)) return `SVG 不允许元素 <${tag}>`;
    if (!rootSeen) {
      if (tag !== 'svg') return 'SVG 根元素必须是 <svg>';
      rootSeen = true;
    } else if (!stack.length) return 'SVG 只能有一个根元素';
    if (DRAWABLE.has(tag)) drawable = true;
    let pos = 0;
    const seenAttrs = new Set();
    const attrs = {};
    while (pos < tail.length) {
      const ws = tail.slice(pos).match(/^\s+/);
      if (!ws) return 'SVG 属性之间需要空格';
      pos += ws[0].length;
      if (pos >= tail.length) break;
      const a = tail.slice(pos).match(/^([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/);
      if (!a) return 'SVG 属性格式非法';
      const [, name, quoted] = a;
      pos += a[0].length;
      if ((!ATTRS.has(name) && !name.startsWith('aria-') && !name.startsWith('data-')) || /^on/i.test(name)) return `SVG 不允许属性 ${name}`;
      if (seenAttrs.has(name)) return `SVG 属性 ${name} 重复`;
      seenAttrs.add(name);
      const value = quoted.slice(1, -1);
      if (/[<\\&]/.test(value)) return 'SVG 属性中不支持转义或实体';
      attrs[name] = value;
      if (name === 'xmlns:xlink' && value === 'http://www.w3.org/1999/xlink') hasXlinkDeclaration = true;
      const namespace = name === 'xmlns' && value === 'http://www.w3.org/2000/svg' || name === 'xmlns:xlink' && value === 'http://www.w3.org/1999/xlink';
      if (name === 'xmlns' && value !== 'http://www.w3.org/2000/svg') return 'SVG 命名空间非法';
      if (/(?:javascript:|data:|vbscript:|https?:|file:|\/\/|\\\\)/i.test(value) && !namespace && name !== 'viewBox') return `SVG 属性 ${name} 含外部或主动内容`;
      if ((name === 'href' || name === 'xlink:href') && !/^#[\w.:-]+$/.test(value)) return 'SVG 只允许内部 href 引用';
      if ((name === 'href' || name === 'xlink:href') && !['use', 'linearGradient', 'radialGradient'].includes(tag)) return 'SVG href 只能用于 use 或渐变';
      if (name === 'href' || name === 'xlink:href') refs.push({ id: value.slice(1), kind: `${name}:${tag}` });
      if (name === 'style') {
        for (const declaration of value.split(';')) {
          if (!declaration.trim()) continue;
          const [prop, ...rest] = declaration.split(':');
          const val = rest.join(':').trim();
          if (!STYLE_PROPS.has(prop.trim()) || !val || /url\s*\(/i.test(val) && !/^url\(\s*['"]?#[\w.:-]+['"]?\s*\)$/i.test(val)) return 'SVG style 含不支持或危险内容';
        }
      }
      for (const u of value.matchAll(/url\(([^)]*)\)/gi)) {
        const target = u[1].trim().replace(/^['"]|['"]$/g, '');
        if (!/^#[\w.:-]+$/.test(target)) return 'SVG 只允许内部 url(#id) 引用';
        refs.push({ id: target.slice(1), kind: name });
      }
      if (name === 'id') {
        if (!/^[\w.:-]+$/.test(value) || ids.has(value)) return 'SVG id 非法或重复';
        ids.set(value, tag);
      }
    }
    if (seenAttrs.has('xlink:href') && !hasXlinkDeclaration) return 'SVG xlink 命名空间非法';
    if (tag === 'svg' && attrs.viewBox !== undefined) {
      const numbers = attrs.viewBox.trim().split(/[\s,]+/).map(Number);
      if (numbers.length !== 4 || !numbers.every(Number.isFinite) || numbers[2] <= 0 || numbers[3] <= 0) return 'SVG viewBox 非法';
    }
    if (!selfClose) {
      if (stack.length >= 64) return 'SVG 嵌套层级过深';
      stack.push(tag);
    }
  }
  if (!rootSeen || stack.length) return 'SVG XML 标签未正确闭合';
  if (!drawable) return 'SVG 没有可绘制图形';
  for (const ref of refs) {
    const targetTag = ids.get(ref.id);
    if (!targetTag) return 'SVG 内部引用目标不存在';
    if (ref.kind === 'href:use' || ref.kind === 'xlink:href:use') {
      if (!['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'].includes(targetTag)) return 'SVG use 引用目标类型非法';
    }
    if (ref.kind === 'href:linearGradient' || ref.kind === 'xlink:href:linearGradient' || ref.kind === 'href:radialGradient' || ref.kind === 'xlink:href:radialGradient') {
      if (targetTag !== 'linearGradient' && targetTag !== 'radialGradient') return 'SVG 渐变引用目标类型非法';
    }
    if (ref.kind === 'clip-path' && targetTag !== 'clipPath') return 'SVG clip-path 引用目标类型非法';
    if ((ref.kind === 'fill' || ref.kind === 'stroke') && targetTag !== 'linearGradient' && targetTag !== 'radialGradient') return 'SVG paint 引用目标类型非法';
  }
  return '';
}
