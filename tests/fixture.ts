import AdmZip from 'adm-zip';

// Minimal valid 2x2 PNG bytes for synthetic EPUB fixture
export const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000001649444154789c63f8cfc0f01f00050001ff00fe000000000021c9020572c6936a0000000049454e44ae426082',
  'hex'
);

export function createMinimalEpubBuffer(): Buffer {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile(
    'META-INF/container.xml',
    Buffer.from(
      `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
    )
  );
  zip.addFile(
    'OEBPS/content.opf',
    Buffer.from(
      `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>测试精读样本书</dc:title>
    <dc:creator>测试作者</dc:creator>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="fig1" href="images/fig1.png" media-type="image/png"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`
    )
  );
  zip.addFile(
    'OEBPS/toc.ncx',
    Buffer.from(
      `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1"><navLabel><text>第一章 认知启发式</text></navLabel><content src="text/ch1.xhtml"/></navPoint>
    <navPoint id="np2" playOrder="2"><navLabel><text>第二章 社会影响与从众</text></navLabel><content src="text/ch2.xhtml"/></navPoint>
  </navMap>
</ncx>`
    )
  );
  zip.addFile('OEBPS/images/cover.png', TINY_PNG);
  zip.addFile('OEBPS/images/fig1.png', TINY_PNG);
  zip.addFile(
    'OEBPS/text/ch1.xhtml',
    Buffer.from(
      `<html><body><h1>第一章 认知启发式</h1><p>人类大脑常用启发式快速判断，但也容易产生系统性偏差。</p><img src="../images/fig1.png" alt="认知偏差示意图"/><p>理解锚定效应有助于做出更理性的决策。</p></body></html>`
    )
  );
  zip.addFile(
    'OEBPS/text/ch2.xhtml',
    Buffer.from(
      `<html><body><h1>第二章 社会影响与从众</h1><p>阿希线段实验揭示了规范性社会影响与信息性社会影响的差异。</p><p>不同文化背景下的从众比例存在显著差异。</p></body></html>`
    )
  );
  return zip.toBuffer();
}
