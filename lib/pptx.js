'use strict';
/*
 * PPTX writer. Each slide is the rendered slide with its text removed, used as
 * the slide background, plus native text boxes placed where the text was. The
 * deck looks like the design and the words stay editable in PowerPoint,
 * Keynote and Google Slides.
 *
 * Geometry: a 1920×1080 CSS slide maps onto the 13.333×7.5 in widescreen
 * slide, so 1 CSS px = 6350 EMU and 1 CSS px of type = 0.5 pt.
 */

const zip = require('./zip');

const EMU_PER_PX = 6350;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function xmlEscape(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const emu = (px) => Math.round((Number.isFinite(px) ? px : 0) * EMU_PER_PX);
/** PowerPoint font size in hundredths of a point; the schema allows 100…400000. */
const fontSz = (px) => Math.max(100, Math.min(400000, Math.round((Number.isFinite(px) && px > 0 ? px : 16) * 50)));

/** "rgb(1, 2, 3)", "rgba(1 2 3 / .5)" or "#abc" → { hex, alpha } */
function parseColor(c) {
  const m = String(c || '').match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)/i);
  if (m) {
    let a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
    if (!Number.isFinite(a)) a = 1;
    const hex = [m[1], m[2], m[3]].map((v) => Math.min(255, Number(v)).toString(16).padStart(2, '0')).join('');
    return { hex: hex.toUpperCase(), alpha: a };
  }
  const h = String(c || '').match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (h) {
    const v = h[1].length === 3 ? h[1].split('').map((x) => x + x).join('') : h[1];
    return { hex: v.toUpperCase(), alpha: 1 };
  }
  return { hex: '000000', alpha: 1 };
}

function runProps(run) {
  const size = fontSz(run.size);
  const { hex, alpha } = parseColor(run.color);
  const alphaXml = alpha < 1 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : '';
  const font = xmlEscape(run.font || 'Arial');
  const spc = run.letterSpacing ? ` spc="${Math.round(run.letterSpacing * 50)}"` : '';
  return `<a:rPr lang="en-US" sz="${size}" b="${run.bold ? 1 : 0}" i="${run.italic ? 1 : 0}"${run.underline ? ' u="sng"' : ''}${spc} dirty="0">` +
    `<a:solidFill><a:srgbClr val="${hex}">${alphaXml}</a:srgbClr></a:solidFill><a:latin typeface="${font}"/><a:cs typeface="${font}"/></a:rPr>`;
}

function runXml(run) {
  const props = runProps(run);
  return String(run.text).split('\n')
    .map((t, i) => (i ? `<a:br>${props}</a:br>` : '') + (t ? `<a:r>${props}<a:t>${xmlEscape(t)}</a:t></a:r>` : ''))
    .join('');
}

function boxXml(box, id) {
  // The viewer's fallback font is often wider than the web font, and a wider
  // face wraps onto an extra line. Give the box slack on the side text grows to.
  const slack = Math.min(box.w * 0.08, 60);
  let x = box.x;
  if (box.align === 'center') x -= slack / 2;
  else if (box.align === 'right' || box.align === 'end') x -= slack;
  const w = box.w + slack;
  const algn = { left: 'l', start: 'l', center: 'ctr', right: 'r', end: 'r', justify: 'just' }[box.align] || 'l';
  const lnSpc = box.lineHeight ? `<a:lnSpc><a:spcPts val="${Math.round(box.lineHeight * 50)}"/></a:lnSpc>` : '';
  const bullet = box.bullet ? `<a:buFont typeface="Arial"/><a:buChar char="${xmlEscape(box.bullet)}"/>` : '<a:buNone/>';
  const indent = box.bullet ? ' marL="342900" indent="-342900"' : '';
  const runs = box.runs || [];
  const first = runs[0] || {};
  const para = `<a:p><a:pPr algn="${algn}"${indent}>${lnSpc}<a:spcBef><a:spcPts val="0"/></a:spcBef>${bullet}</a:pPr>` +
    `${runs.map(runXml).join('')}<a:endParaRPr lang="en-US" sz="${fontSz(first.size)}" dirty="0"/></a:p>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${emu(Math.max(0, x))}" y="${emu(Math.max(0, box.y))}"/><a:ext cx="${emu(w)}" cy="${emu(Math.max(1, box.h))}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${para}</p:txBody></p:sp>`;
}

const EMPTY_TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

function slideXml(slide, index) {
  const boxes = (slide.boxes || []).map((b, i) => boxXml(b, i + 2)).join('');
  return `${XML}<p:sld ${NS}><p:cSld name="Slide ${index}">` +
    '<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rId2"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>' +
    `<p:spTree>${EMPTY_TREE}${boxes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function rels(list) {
  return `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.includes('/') ? type : REL + '/' + type}" Target="${target}"/>`).join('') +
    '</Relationships>';
}

const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Drafthouse"><a:themeElements>` +
  '<a:clrScheme name="Drafthouse"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F1F1F"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>' +
  '<a:fontScheme name="Drafthouse"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>' +
  '<a:fmtScheme name="Drafthouse"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>' +
  '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>' +
  '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
  '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>' +
  '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';

const MASTER = `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>` +
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
  '<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>';

const LAYOUT = `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const CT = (part) => `application/vnd.openxmlformats-officedocument.${part}+xml`;

/**
 * slides: [{ image: Buffer, imageExt: 'jpeg'|'png', boxes: [{x,y,w,h,align,lineHeight,bullet,runs:[{text,size,color,font,bold,italic,underline,letterSpacing}]}] }]
 * opts: { title, widthPx = 1920, heightPx = 1080 }
 */
function build(slides, opts = {}) {
  if (!slides || !slides.length) throw new Error('No slides to export');
  const W = emu(opts.widthPx || 1920);
  const H = emu(opts.heightPx || 1080);
  const exts = [...new Set(slides.map((s) => s.imageExt || 'png'))];
  const files = [];
  files.push({
    name: '[Content_Types].xml',
    data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      exts.map((e) => `<Default Extension="${e}" ContentType="image/${e === 'jpg' ? 'jpeg' : e}"/>`).join('') +
      `<Override PartName="/ppt/presentation.xml" ContentType="${CT('presentationml.presentation.main')}"/>` +
      `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT('presentationml.slideMaster')}"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT('presentationml.slideLayout')}"/>` +
      `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT('theme')}"/>` +
      `<Override PartName="/ppt/presProps.xml" ContentType="${CT('presentationml.presProps')}"/>` +
      `<Override PartName="/ppt/viewProps.xml" ContentType="${CT('presentationml.viewProps')}"/>` +
      `<Override PartName="/ppt/tableStyles.xml" ContentType="${CT('presentationml.tableStyles')}"/>` +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      `<Override PartName="/docProps/app.xml" ContentType="${CT('extended-properties')}"/>` +
      slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT('presentationml.slide')}"/>`).join('') +
      '</Types>',
  });
  files.push({ name: '_rels/.rels', data: rels([
    ['rId1', 'officeDocument', 'ppt/presentation.xml'],
    ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
    ['rId3', 'extended-properties', 'docProps/app.xml'],
  ]) });
  files.push({ name: 'docProps/core.xml', data: `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEscape(opts.title || 'Drafthouse deck')}</dc:title><dc:creator>Drafthouse Studio</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>` });
  files.push({ name: 'docProps/app.xml', data: `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Drafthouse Studio</Application><Slides>${slides.length}</Slides></Properties>` });
  files.push({
    name: 'ppt/presentation.xml',
    data: `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join('')}</p:sldIdLst>` +
      `<p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
  });
  files.push({ name: 'ppt/_rels/presentation.xml.rels', data: rels([
    ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
    ['rId2', 'theme', 'theme/theme1.xml'],
    ['rId3', 'presProps', 'presProps.xml'],
    ['rId4', 'viewProps', 'viewProps.xml'],
    ['rId5', 'tableStyles', 'tableStyles.xml'],
    ...slides.map((_, i) => [`rId${i + 10}`, 'slide', `slides/slide${i + 1}.xml`]),
  ]) });
  files.push({ name: 'ppt/presProps.xml', data: `${XML}<p:presentationPr ${NS}/>` });
  files.push({ name: 'ppt/viewProps.xml', data: `${XML}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>` });
  files.push({ name: 'ppt/tableStyles.xml', data: `${XML}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>` });
  files.push({ name: 'ppt/theme/theme1.xml', data: THEME });
  files.push({ name: 'ppt/slideMasters/slideMaster1.xml', data: MASTER });
  files.push({ name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]) });
  files.push({ name: 'ppt/slideLayouts/slideLayout1.xml', data: LAYOUT });
  files.push({ name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]) });
  slides.forEach((s, i) => {
    const n = i + 1;
    const ext = s.imageExt || 'png';
    files.push({ name: `ppt/media/slide${n}.${ext}`, data: s.image, store: true });
    files.push({ name: `ppt/slides/slide${n}.xml`, data: slideXml(s, n) });
    files.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'image', `../media/slide${n}.${ext}`]]) });
  });
  return zip.write(files);
}

module.exports = { build, parseColor, xmlEscape, EMU_PER_PX };
