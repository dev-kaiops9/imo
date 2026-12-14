/* =========================================================================
   RENWAS — pembuat PDF "DATA DUKUNG RENWAS" (A4, 5 tabel per halaman)

   Dipakai di browser (pdf-lib dari CDN -> global PDFLib) dan di Node (uji).
   Tidak menyentuh/memanggil kode menu lain.

   Aturan tata letak:
   - Satu tabel = satu tanggal kalender. Tanggal 1..akhir bulan, 5 tabel
     per halaman (tgl 1-5, 6-10, ...). Tanggal belum diisi = tabel kosong
     (NO dan tanggal tetap tercetak).
   - Ukuran tabel TETAP. Rencana Kerja maksimal 8 baris tampilan; tiap butir
     diberi awalan "- ". Lebar teks & ukuran huruf di bawah HARUS sama dengan
     yang dipakai form (renwas/assets/js/per-hari.js) agar hitungan barisnya
     sama.
   - Foto di kolom Dokumentasi mengikuti grid (1: 1x1, 2: 2x1, 3: 3x1,
     4: 2x2) dan MEMENUHI kotaknya sampai ke garis, tanpa celah. Foto sudah
     dipotong oleh pengguna di form (geser/zoom); generator hanya memastikan
     isi penuh (cover) dan terpangkas rapi.
   - Hari libur: Rencana Kerja "LIBUR", Realisasi YA, Dokumentasi tulisan
     LIBUR merah (tanpa foto).
   ========================================================================= */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("pdf-lib"));
  else root.RenwasPdf = factory(root.PDFLib);
})(typeof self !== "undefined" ? self : this, function (PDFLib) {
  "use strict";

  var PDFDocument = PDFLib.PDFDocument, StandardFonts = PDFLib.StandardFonts, rgb = PDFLib.rgb;

  // ---------------- Ukuran (satuan: point, 1 pt = 1/72 inci) ----------------
  var L = {
    PAGE_W: 595.28, PAGE_H: 841.89,
    MARGIN_X: 18,
    TABLES_PER_PAGE: 5,
    TABLE_TOP: 150,                // jarak dari tepi atas kertas ke garis atas tabel
    HEAD_H1: 31, HEAD_H2: 31,      // tinggi baris header (REALISASI + sub YA/TIDAK)
    ROW_H: 108,                    // tinggi satu tabel (tetap)
    COLS: [35.25, 91.5, 152.25, 39.75, 57.75, 182.25], // NO, TANGGAL, RENCANA, YA, TIDAK, DOKUMENTASI
    RENCANA_FONT_SIZE: 10,
    RENCANA_LEADING: 12,
    RENCANA_PAD_X: 6.75,
    RENCANA_PAD_TOP: 4,
    RENCANA_MAX_LINES: 8,
    RENCANA_PREFIX: "- ",
    PHOTO_INSET: 0.375             // foto memenuhi sel Dokumentasi sampai ke garis (setengah tebal garis 0,75 pt), tanpa celah
  };
  L.TABLE_W = L.COLS.reduce(function (a, b) { return a + b; }, 0);
  L.RENCANA_TEXT_W = L.COLS[2] - 2 * L.RENCANA_PAD_X; // 138.75 pt (= 185 px)
  L.DOC_W = L.COLS[5] - 2 * L.PHOTO_INSET;            // 181.5 pt  (area foto, harus sama dengan form)
  L.DOC_H = L.ROW_H - 2 * L.PHOTO_INSET;              // 107.25 pt

  var BLUE = rgb(0.259, 0.522, 0.957);   // biru header
  var BLACK = rgb(0, 0, 0), WHITE = rgb(1, 1, 1), RED = rgb(0.882, 0.114, 0.114);
  var BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

  function daysInMonth(year, month) { return new Date(year, month, 0).getDate(); } // month 1-12
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function pageCount(year, month) { return Math.ceil(daysInMonth(year, month) / L.TABLES_PER_PAGE); }

  // ---------------- Teks aman & muat lebar ----------------
  // Font standar PDF (Helvetica) hanya bisa menulis huruf Latin dasar (WinAnsi). Karakter lain
  // (mis. "ē", emoji, huruf non-Latin) akan membuat PDF GAGAL dibuat, jadi diganti: huruf beraksen
  // dicarikan padanan dasarnya (ē -> e), sisanya menjadi "?".
  var encCache = {};
  function safeText(font, text) {
    var out = "";
    Array.from(String(text == null ? "" : text).replace(/[\r\n\t]+/g, " ")).forEach(function (ch) { out += safeChar(font, ch); });
    return out;
  }
  function safeChar(font, ch) {
    var key = ch;
    if (encCache[key] !== undefined) return encCache[key];
    var res;
    try { font.encodeText(ch); res = ch; }
    catch (e) {
      var base = ch.normalize ? ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : "";
      try { if (base && base !== ch) { font.encodeText(base); res = base; } else { res = "?"; } }
      catch (e2) { res = "?"; }
    }
    encCache[key] = res;
    return res;
  }

  /** Perkecil huruf sampai teks muat di maxW; kalau masih terlalu lebar di ukuran terkecil, dipotong dengan "...". */
  function fitText(font, text, size, minSize, maxW) {
    var sz = size;
    while (sz > minSize && font.widthOfTextAtSize(text, sz) > maxW) sz -= 0.5;
    if (font.widthOfTextAtSize(text, sz) <= maxW) return { text: text, size: sz };
    var cut = text;
    while (cut.length > 1 && font.widthOfTextAtSize(cut + "...", sz) > maxW) cut = cut.slice(0, -1);
    return { text: cut + "...", size: sz };
  }

  // ---------------- Pembungkus teks (sama dengan hitungan di form) ----------------
  function wrapText(text, font, size, maxW) {
    var words = String(text).split(/\s+/).filter(Boolean);
    var lines = [], cur = "";
    function w(t) { return font.widthOfTextAtSize(t, size); }
    words.forEach(function (word) {
      var test = cur ? cur + " " + word : word;
      if (w(test) <= maxW) { cur = test; return; }
      if (cur) { lines.push(cur); cur = ""; }
      var chunk = "";                       // kata lebih lebar dari sel -> potong per karakter
      for (var i = 0; i < word.length; i++) {
        if (w(chunk + word[i]) > maxW && chunk) { lines.push(chunk); chunk = ""; }
        chunk += word[i];
      }
      cur = chunk;
    });
    if (cur || !lines.length) lines.push(cur);
    return lines;
  }

  /** Baris tampilan Rencana Kerja satu hari (sudah berawalan "- "), dipotong paling banyak 8 baris. */
  function rencanaLines(entry, font) {
    if (!entry) return [];
    var items = (entry.libur ? ["LIBUR"] : (entry.rencana || [])).filter(function (s) { return String(s).trim() !== ""; });
    var out = [];
    items.forEach(function (it) {
      var text = safeText(font, entry.libur ? String(it) : L.RENCANA_PREFIX + String(it).trim());
      wrapText(text, font, L.RENCANA_FONT_SIZE, L.RENCANA_TEXT_W).forEach(function (ln) { out.push(ln); });
    });
    return out.slice(0, L.RENCANA_MAX_LINES);
  }

  // ---------------- Gambar ----------------
  function sniff(bytes) {
    if (bytes && bytes.length > 3) {
      if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
    }
    return null;
  }
  function embed(doc, bytes) {
    var t = sniff(bytes);
    if (t === "jpg") return doc.embedJpg(bytes);
    if (t === "png") return doc.embedPng(bytes);
    return Promise.resolve(null);
  }
  function gridDims(n) { return n === 4 ? { cols: 2, rows: 2 } : n === 3 ? { cols: 3, rows: 1 } : n === 2 ? { cols: 2, rows: 1 } : { cols: 1, rows: 1 }; }

  // ---------------- Gambar halaman ----------------
  function drawHeader(page, fonts, ctx, assets) {
    var H = L.PAGE_H;
    // Logo kiri (Danantara), tengah (CITAR), kanan (KAI)
    if (assets.imgDanantara) {
      var h1 = 34, w1 = h1 * assets.imgDanantara.width / assets.imgDanantara.height;
      page.drawImage(assets.imgDanantara, { x: 18, y: H - 16 - h1, width: w1, height: h1 });
    }
    if (assets.imgCitar) {
      var h2 = 26, w2 = h2 * assets.imgCitar.width / assets.imgCitar.height;  // sejajar tengah dengan logo lain (tengah = 33 pt dari atas)
      page.drawImage(assets.imgCitar, { x: (L.PAGE_W - w2) / 2, y: H - 33 - h2 / 2, width: w2, height: h2 });
    } else {
      // tempat logo CITAR (file belum ada)
      page.drawRectangle({ x: 240, y: H - 50, width: 112, height: 34, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.75, borderDashArray: [3, 2] });
      var ph = "LOGO CITAR", pw = fonts.reg.widthOfTextAtSize(ph, 8);
      page.drawText(ph, { x: 240 + (112 - pw) / 2, y: H - 36, size: 8, font: fonts.reg, color: rgb(0.5, 0.5, 0.5) });
    }
    if (assets.imgKai) {
      var h3 = 34, w3 = h3 * assets.imgKai.width / assets.imgKai.height;
      page.drawImage(assets.imgKai, { x: L.PAGE_W - 18 - w3, y: H - 16 - h3, width: w3, height: h3 });
    }
    // Judul
    // Judul diisi nama stasiun akun yang login; dikecilkan otomatis bila nama stasiun panjang.
    var stasiunTxt = safeText(fonts.bold, String(ctx.stasiun || "").trim()).toUpperCase();
    var tFit = fitText(fonts.bold, "DATA DUKUNG RENWAS STASIUN " + stasiunTxt, 16, 9, L.TABLE_W);
    var tw = fonts.bold.widthOfTextAtSize(tFit.text, tFit.size);
    page.drawText(tFit.text, { x: (L.PAGE_W - tw) / 2, y: H - 78, size: tFit.size, font: fonts.bold, color: BLACK });
    // Identitas
    // NAMA & NIPP = data akun; JABATAN = "KEPALA STASIUN" + nama stasiun akun (menu ini khusus Kepala Stasiun).
    var rows = [
      ["NAMA", safeText(fonts.bold, String(ctx.nama || "").trim()).toUpperCase()],
      ["NIPP", safeText(fonts.bold, String(ctx.nipp || "").trim())],
      ["JABATAN", "KEPALA STASIUN " + stasiunTxt]
    ];
    var valueMaxW = L.PAGE_W - L.MARGIN_X - 134;
    rows.forEach(function (r, i) {
      var y = H - (102 + i * 16);
      var f = fitText(fonts.bold, ": " + r[1], 12, 8, valueMaxW);
      page.drawText(r[0], { x: 26, y: y, size: 12, font: fonts.bold, color: BLACK });
      page.drawText(f.text, { x: 134, y: y, size: f.size, font: fonts.bold, color: BLACK });
    });
  }

  function cellRect(page, x, yTop, w, h, fill) {
    page.drawRectangle({
      x: x, y: L.PAGE_H - yTop - h, width: w, height: h,
      borderColor: BLACK, borderWidth: 0.75, color: fill || undefined
    });
  }
  function centerText(page, text, font, size, x, w, yBaseTop, color) {
    var tw = font.widthOfTextAtSize(text, size);
    page.drawText(text, { x: x + (w - tw) / 2, y: L.PAGE_H - yBaseTop, size: size, font: font, color: color || BLACK });
  }

  function drawTableHeader(page, fonts) {
    var x0 = L.MARGIN_X, y0 = L.TABLE_TOP, c = L.COLS, hh = L.HEAD_H1 + L.HEAD_H2;
    var xs = [x0]; c.forEach(function (w) { xs.push(xs[xs.length - 1] + w); });
    // sel besar: NO, TANGGAL, RENCANA KERJA, DOKUMENTASI
    [[0, "NO"], [1, "TANGGAL"], [2, "RENCANA KERJA"], [5, "DOKUMENTASI"]].forEach(function (p) {
      cellRect(page, xs[p[0]], y0, c[p[0]], hh, BLUE);
      centerText(page, p[1], fonts.bold, 11.5, xs[p[0]], c[p[0]], y0 + hh / 2 + 4, WHITE);
    });
    // REALISASI (gabungan YA + TIDAK) lalu sub kolom
    var rw = c[3] + c[4];
    cellRect(page, xs[3], y0, rw, L.HEAD_H1, BLUE);
    centerText(page, "REALISASI", fonts.bold, 11.5, xs[3], rw, y0 + L.HEAD_H1 / 2 + 4, WHITE);
    cellRect(page, xs[3], y0 + L.HEAD_H1, c[3], L.HEAD_H2, BLUE);
    centerText(page, "YA", fonts.bold, 11.5, xs[3], c[3], y0 + L.HEAD_H1 + L.HEAD_H2 / 2 + 4, WHITE);
    cellRect(page, xs[4], y0 + L.HEAD_H1, c[4], L.HEAD_H2, BLUE);
    centerText(page, "TIDAK", fonts.bold, 11.5, xs[4], c[4], y0 + L.HEAD_H1 + L.HEAD_H2 / 2 + 4, WHITE);
    return xs;
  }

  function drawPhotos(page, fonts, entry, xs, yTop, photoImgs) {
    var cx = xs[5], cw = L.COLS[5], ch = L.ROW_H;
    if (entry.libur) {
      centerText(page, "LIBUR", fonts.bold, 30, cx, cw, yTop + ch / 2 + 10, RED);
      return;
    }
    if (!photoImgs || !photoImgs.length) return;
    // Foto memenuhi area sel sampai garis, TANPA celah antarfoto. Tiap foto diisi mode "cover"
    // (dipotong bila rasio berbeda) dan dipangkas persis di kotaknya.
    var g = gridDims(entry.grid || 1);
    var rx = cx + L.PHOTO_INSET, ry = yTop + L.PHOTO_INSET;
    var sw = L.DOC_W / g.cols, sh = L.DOC_H / g.rows;
    photoImgs.slice(0, g.cols * g.rows).forEach(function (img, i) {
      if (!img) return;
      var col = i % g.cols, row = Math.floor(i / g.cols);
      var x = rx + col * sw, yt = ry + row * sh;
      var s = Math.max(sw / img.width, sh / img.height);
      var iw = img.width * s, ih = img.height * s;
      var dx = x + (sw - iw) / 2, dyTop = yt + (sh - ih) / 2;
      page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.rectangle(x, L.PAGE_H - yt - sh, sw, sh), PDFLib.clip(), PDFLib.endPath());
      page.drawImage(img, { x: dx, y: L.PAGE_H - dyTop - ih, width: iw, height: ih });
      page.pushOperators(PDFLib.popGraphicsState());
    });
  }

  function drawRow(page, fonts, xs, yTop, day, ctx, entry, photoImgs) {
    var c = L.COLS, h = L.ROW_H;
    for (var i = 0; i < 6; i++) cellRect(page, xs[i], yTop, c[i], h);
    // NO + tanggal tetap tercetak walau tabel kosong
    page.drawText(String(day), { x: xs[0] + 7, y: L.PAGE_H - yTop - 17, size: 12, font: fonts.reg, color: BLACK });
    var tgl = pad2(day) + " - " + pad2(ctx.month) + " - " + ctx.year;
    centerText(page, tgl, fonts.reg, 10.5, xs[1], c[1], yTop + 16, BLACK);
    if (!entry) return;

    // Rencana Kerja
    rencanaLines(entry, fonts.reg).forEach(function (ln, i) {
      page.drawText(ln, {
        x: xs[2] + L.RENCANA_PAD_X,
        y: L.PAGE_H - yTop - L.RENCANA_PAD_TOP - L.RENCANA_FONT_SIZE - i * L.RENCANA_LEADING,
        size: L.RENCANA_FONT_SIZE, font: fonts.reg, color: BLACK
      });
    });
    // Realisasi
    var ya = entry.libur || entry.realisasi !== "TIDAK";
    centerText(page, "v", fonts.reg, 12, ya ? xs[3] : xs[4], ya ? c[3] : c[4], yTop + 16, BLACK);
    // Dokumentasi
    drawPhotos(page, fonts, entry, xs, yTop, photoImgs);
  }

  function drawFooter(page) {
    // Hiasan sudut kanan bawah (perkiraan bentuk; ganti dengan gambar asli bila ada)
    var W = L.PAGE_W, H = L.PAGE_H;
    function poly(pts, color) {
      var path = "M " + pts.map(function (p) { return p[0] + " " + p[1]; }).join(" L ") + " Z"; // koordinat SVG (y ke bawah)
      page.drawSvgPath(path, { x: 0, y: H, color: color, borderWidth: 0 });
    }
    poly([[W, 764], [W, H], [400, H]], rgb(0.929, 0.420, 0.137));
    poly([[W, 782], [W, H], [462, H]], rgb(0.969, 0.58, 0.114));
  }

  // ---------------- API utama ----------------
  /**
   * @param {Object} data { stasiun, nama, nipp, tahun, bulan(1-12), entries: { "1": {libur, rencana[], realisasi, grid, fotos:[Uint8Array]} } }
   * @param {Object} assets { logoDanantara, logoKai, logoCitar? }  (Uint8Array PNG/JPG)
   * @param {Object} [opts] { pages: [nomor halaman 1-based] }  -> hanya halaman itu yang dibuat
   * @returns {Promise<Uint8Array>}
   */
  async function build(data, assets, opts) {
    assets = assets || {}; opts = opts || {};
    var doc = await PDFDocument.create();
    var fonts = { reg: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
    var imgs = {
      imgDanantara: assets.logoDanantara ? await embed(doc, assets.logoDanantara) : null,
      imgKai: assets.logoKai ? await embed(doc, assets.logoKai) : null,
      imgCitar: assets.logoCitar ? await embed(doc, assets.logoCitar) : null
    };
    var ctx = { stasiun: data.stasiun, nama: data.nama, nipp: data.nipp, year: data.tahun, month: data.bulan };
    var nDays = daysInMonth(data.tahun, data.bulan), nPages = pageCount(data.tahun, data.bulan);
    var wanted = opts.pages && opts.pages.length ? opts.pages : null;

    for (var p = 1; p <= nPages; p++) {
      if (wanted && wanted.indexOf(p) === -1) continue;
      var page = doc.addPage([L.PAGE_W, L.PAGE_H]);
      drawHeader(page, fonts, ctx, imgs);
      var xs = drawTableHeader(page, fonts);
      for (var r = 0; r < L.TABLES_PER_PAGE; r++) {
        var day = (p - 1) * L.TABLES_PER_PAGE + r + 1;
        if (day > nDays) break;                                  // halaman terakhir bisa kurang dari 5 tabel
        var entry = (data.entries || {})[day] || null;
        var photoImgs = [];
        if (entry && !entry.libur && entry.fotos) {
          for (var k = 0; k < entry.fotos.length; k++) photoImgs.push(entry.fotos[k] ? await embed(doc, entry.fotos[k]) : null);
        }
        drawRow(page, fonts, xs, L.TABLE_TOP + L.HEAD_H1 + L.HEAD_H2 + r * L.ROW_H, day, ctx, entry, photoImgs);
      }
      drawFooter(page);
    }
    doc.setTitle(safeText(fonts.bold, "DATA DUKUNG RENWAS " + String(data.stasiun || "").toUpperCase() + " " + BULAN[data.bulan - 1].toUpperCase() + " " + data.tahun));
    return doc.save();
  }

  /** Data kop dari akun yang login (session "imoUser"): nama, NIPP, dan nama stasiun. */
  function identityFromUser(user) {
    user = user || {};
    return { nama: String(user.nama || "").trim(), nipp: String(user.nipp || "").trim(), stasiun: String(user.stasiun || "").trim() };
  }

  return { build: build, LAYOUT: L, BULAN: BULAN, daysInMonth: daysInMonth, pageCount: pageCount, wrapText: wrapText, rencanaLines: rencanaLines, safeText: safeText, fitText: fitText, identityFromUser: identityFromUser };
});
