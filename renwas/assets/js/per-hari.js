/* =========================================================================
   RENWAS — Per Hari (Pencatatan Pengawasan Kepala Stasiun)
   Halaman ini berdiri sendiri (dimuat di iframe dashboard) dan TIDAK
   memanggil/menyentuh kode menu lain. Langkah:
     1. Data RENWAS : Tanggal, Rencana Kerja, Realisasi (YA/TIDAK, default YA)
     2. Unggah Foto : foto RENWAS — pilih grid 1/2/3/4 foto, tiap kotak
                      menerima satu foto (semua format foto)
   Penyimpanan ke backend belum ada (dibahas di tahap berikutnya) — foto
   untuk sementara hanya ditampung di browser.
   ========================================================================= */
(function () {
  "use strict";

  var SESSION_STORAGE_KEY = "imoUser";
  // Area foto di dalam sel Dokumentasi PDF (pt) — HARUS sama dengan renwas-pdf.js (sel 182,25 x 108 pt dikurangi garis 0,375 pt tiap sisi)
  var DOC_W_PT = 181.5, DOC_H_PT = 107.25;
  var EXPORT_DPI = 300;          // resolusi foto jadi yang disimpan/dicetak
  var ZOOM_MAX = 5;              // zoom 1 = foto pas memenuhi kotak (tanpa ruang kosong)
  var MAX_SOURCE_PX = 3200;      // sisi terpanjang foto sumber (lebih besar diperkecil dulu)
  var LONG_PRESS_MS = 500;       // tahan selama ini untuk mulai menukar posisi
  var DRAG_THRESHOLD = 6;        // px: geseran lebih kecil dari ini dianggap sentuhan biasa
  var NOMINAL_FRAME_W = 486;     // lebar bingkai bila ukuran layar tidak terbaca

  // ---- Ukuran kolom Rencana Kerja pada tabel A4 (HARUS sama dengan pembuat PDF nanti) ----
  var RENCANA_MAX_LINES = 8;                                   // maksimal baris tampilan per tabel
  var RENCANA_FONT_PX = 13.33;                                 // ~10 pt
  var RENCANA_FONT = "Arial, Helvetica, sans-serif";
  var RENCANA_WIDTH_PX = 185;                                  // lebar teks di dalam sel (± 49 mm)
  var RENCANA_PREFIX = "- ";                                   // awalan otomatis tiap butir

  var liburOn = false;
  var MAX_SLOTS = 4;
  var gridCount = 1;                     // jumlah kotak foto yang tampil (1-4)
  var slots = [null, null, null, null];  // tiap kotak: null atau { name, src, url, natW, natH, zoom, u, v }
  var selected = -1;                     // kotak foto yang sedang dipilih
  var targetSlot = 0;                    // kotak yang sedang diisi lewat pemilih file

  function $(id) { return document.getElementById(id); }

  // ---------- Toast ----------
  function toast(msg, type) {
    var stack = $("toastStack");
    var el = document.createElement("div");
    el.className = "toast" + (type === "error" ? " toast--error" : type === "warn" ? " toast--warn" : "");
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 3500);
  }

  // ---------- Identitas dari sesi login ----------
  function loadIdentity() {
    var user = null;
    try { user = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY)); } catch (e) { /* abaikan */ }
    if (!user) return;
    $("idNama").textContent = user.nama || "-";
    $("idNipp").textContent = user.nipp || "-";
    $("idJabatan").textContent = user.jabatan || "-";
    $("idStasiun").textContent = user.stasiun || "-";
  }

  // ---------- Stepper ----------
  function goToStep(n) {
    document.querySelectorAll(".step-panel").forEach(function (p) {
      p.classList.toggle("hidden", Number(p.getAttribute("data-panel")) !== n);
    });
    document.querySelectorAll("#stepperNav .step").forEach(function (s) {
      var num = Number(s.getAttribute("data-step"));
      s.classList.toggle("is-active", num === n);
      s.classList.toggle("is-done", num < n);
    });
    if (n === 2) {
      updateSummaryBadge();
      $("liburPanel").classList.toggle("hidden", !liburOn);   // Libur: tulisan LIBUR otomatis, tanpa foto
      $("field-foto").classList.toggle("hidden", liburOn);
    }
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) { window.scrollTo(0, 0); }
  }

  // ---------- Langkah 1 ----------
  function getRealisasi() {
    var r = document.querySelector('input[name="realisasi"]:checked');
    return r ? r.value : "YA";
  }

  function setFieldError(fieldId, inputId, hasError) {
    $(fieldId).classList.toggle("has-error", hasError);
    $(inputId).classList.toggle("is-invalid", hasError);
  }

  function formatTanggal(iso) {
    var p = String(iso || "").split("-");
    return p.length === 3 ? p[2] + "/" + p[1] + "/" + p[0] : iso;
  }

  function updateSummaryBadge() {
    var badge = $("renwasSummaryBadge");
    var tgl = $("tanggal").value;
    if (!tgl) { badge.classList.add("hidden"); return; }
    badge.textContent = formatTanggal(tgl) + (liburOn ? " • LIBUR" : " • Realisasi: " + getRealisasi());
    badge.classList.remove("hidden");
  }

  // ---------- Rencana Kerja (kolom bisa ditambah sebanyak mungkin) ----------
  // Kolom pertama (#rencanaKerja) selalu ada; kolom tambahan bisa dihapus.
  function rencanaInputs() {
    return Array.prototype.slice.call(document.querySelectorAll("#rencanaList .rencana-input"));
  }

  /** Daftar isi Rencana Kerja yang terisi (kolom kosong diabaikan). */
  function getRencanaKerjaList() {
    return rencanaInputs()
      .map(function (el) { return el.value.trim(); })
      .filter(function (v) { return v !== ""; });
  }

  function renumberRencana() {
    rencanaInputs().forEach(function (el, i) {
      el.placeholder = i === 0 ? "Tulis rencana kerja" : "Tulis rencana kerja ke-" + (i + 1);
    });
    updateRencanaMeter();
  }

  function refreshRencanaError() {
    var kosong = getRencanaKerjaList().length === 0;
    setFieldError("field-rencanaKerja", "rencanaKerja", kosong);
  }

  function addRencanaRow() {
    if (rencanaInputs().length >= RENCANA_MAX_LINES) return;
    var row = document.createElement("div");
    row.className = "rencana-row";

    var input = document.createElement("input");
    input.type = "text";
    input.className = "input rencana-input";
    input.autocomplete = "off";
    input.addEventListener("input", function () {
      if (getRencanaKerjaList().length) setFieldError("field-rencanaKerja", "rencanaKerja", false);
    });

    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "rencana-remove";
    remove.setAttribute("aria-label", "Hapus kolom rencana kerja");
    remove.textContent = "×";
    remove.addEventListener("click", function () {
      row.parentNode.removeChild(row);
      renumberRencana();
    });

    row.appendChild(input);
    row.appendChild(remove);
    $("rencanaList").appendChild(row);
    renumberRencana();
    input.focus();
  }

  // ---------- Hitung baris tampilan Rencana Kerja ----------
  var measureCtx;
  function measureWidth(text) {
    if (measureCtx === undefined) {
      try {
        var c = document.createElement("canvas").getContext("2d");
        if (c) c.font = RENCANA_FONT_PX + "px " + RENCANA_FONT;
        measureCtx = c || null;
      } catch (e) { measureCtx = null; }
    }
    if (measureCtx && typeof measureCtx.measureText === "function") return measureCtx.measureText(text).width;
    return text.length * RENCANA_FONT_PX * 0.52; // cadangan kalau canvas tidak tersedia
  }

  /** Jumlah baris tampilan satu butir (membungkus per kata; kata terlalu panjang dipotong). */
  function countLines(text) {
    var words = String(text).split(/\s+/).filter(Boolean);
    var lines = 1, cur = "";
    words.forEach(function (word) {
      var test = cur ? cur + " " + word : word;
      if (measureWidth(test) <= RENCANA_WIDTH_PX) { cur = test; return; }
      if (cur) { lines++; cur = ""; }
      // kata sendiri lebih lebar dari sel -> potong per karakter
      var chunk = "";
      for (var i = 0; i < word.length; i++) {
        if (measureWidth(chunk + word[i]) > RENCANA_WIDTH_PX && chunk) { lines++; chunk = ""; }
        chunk += word[i];
      }
      cur = chunk;
    });
    return lines;
  }

  function rencanaLinesUsed() {
    return getRencanaKerjaList().reduce(function (sum, item) { return sum + countLines(RENCANA_PREFIX + item); }, 0);
  }

  function updateRencanaMeter() {
    var used = rencanaLinesUsed();
    var over = used > RENCANA_MAX_LINES;
    $("rencanaLines").textContent = String(used);
    $("rencanaMax").textContent = String(RENCANA_MAX_LINES);
    $("rencanaMeter").classList.toggle("is-over", over);
    // Tombol tambah mati kalau baris sudah penuh / kolom sudah 8
    $("btnTambahRencana").disabled = used >= RENCANA_MAX_LINES || rencanaInputs().length >= RENCANA_MAX_LINES;
    if (over) {
      $("rencanaError").textContent = "Rencana Kerja melebihi " + RENCANA_MAX_LINES + " baris. Persingkat teksnya.";
      setFieldError("field-rencanaKerja", "rencanaKerja", true);
    } else {
      $("rencanaError").textContent = "Rencana Kerja wajib diisi.";
    }
    return over;
  }

  // ---------- Libur ----------
  function setLibur(on) {
    liburOn = !!on;
    $("liburToggle").checked = liburOn;
    $("liburToggleWrap").classList.toggle("is-on", liburOn);
    $("field-rencanaKerja").classList.toggle("hidden", liburOn);
    var group = document.querySelector("#field-realisasi .choice-group");
    group.classList.toggle("is-locked", liburOn);
    if (liburOn) {
      document.querySelector('input[name="realisasi"][value="YA"]').checked = true; // libur = realisasi YA
    }
    document.querySelectorAll('input[name="realisasi"]').forEach(function (r) { r.disabled = liburOn; });
  }

  function validateStep1() {
    var tanggal = $("tanggal").value;
    setFieldError("field-tanggal", "tanggal", !tanggal);
    if (liburOn) {
      if (!tanggal) { toast("Lengkapi data RENWAS terlebih dahulu.", "error"); return false; }
      return true;
    }
    var rencana = getRencanaKerjaList();
    var over = updateRencanaMeter();
    setFieldError("field-rencanaKerja", "rencanaKerja", rencana.length === 0 || over);
    if (!tanggal || rencana.length === 0) {
      toast("Lengkapi data RENWAS terlebih dahulu.", "error");
      return false;
    }
    if (over) {
      toast("Rencana Kerja melebihi " + RENCANA_MAX_LINES + " baris.", "error");
      return false;
    }
    return true;
  }

  // ---------- Langkah 2: foto RENWAS (bingkai 243 x 144 px, foto memenuhi kotak) ----------
  function isHeic(file) {
    var t = String(file.type || "").toLowerCase();
    var ext = String(file.name || "").split(".").pop().toLowerCase();
    return t === "image/heic" || t === "image/heif" || ext === "heic" || ext === "heif";
  }

  function isImageFile(file) {
    if (file.type && file.type.indexOf("image/") === 0) return true;
    var ext = String(file.name || "").split(".").pop().toLowerCase();
    return ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "avif", "bmp"].indexOf(ext) !== -1;
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function gridDims(n) { return n === 4 ? { cols: 2, rows: 2 } : n === 3 ? { cols: 3, rows: 1 } : n === 2 ? { cols: 2, rows: 1 } : { cols: 1, rows: 1 }; }
  function slotWpt() { return DOC_W_PT / gridDims(gridCount).cols; }
  function slotHpt() { return DOC_H_PT / gridDims(gridCount).rows; }
  function slotRatio() { return slotWpt() / slotHpt(); }

  /**
   * Bagian foto sumber yang tampil di bingkai.
   * zoom 1 = foto "cover" (memenuhi bingkai, tidak ada ruang kosong); u,v (0..1) = posisi geser (0.5 = tengah).
   */
  function cropRect(natW, natH, ratio, zoom, u, v) {
    var swCover = (natW / natH >= ratio) ? natH * ratio : natW;
    var shCover = swCover / ratio;
    var sw = swCover / zoom, sh = shCover / zoom;
    return { sx: u * (natW - sw), sy: v * (natH - sh), sw: sw, sh: sh };
  }

  function slotEl(i) { return $("photoSlots").children[i] || null; }

  function viewDims(i) {
    var el = slotEl(i), r = el ? el.getBoundingClientRect() : null;
    var fw = r && r.width ? r.width : NOMINAL_FRAME_W / gridDims(gridCount).cols;
    var fh = r && r.height ? r.height : fw / slotRatio();
    return { fw: fw, fh: fh };
  }

  function drawSlot(i) {
    var s = slots[i], el = slotEl(i);
    if (!s || !el) return;
    var cv = el.querySelector("canvas");
    if (!cv) return;
    var d = viewDims(i), dpr = window.devicePixelRatio || 1;
    var cw = Math.max(1, Math.round(d.fw * dpr)), ch = Math.max(1, Math.round(d.fh * dpr));
    if (cv.width !== cw) cv.width = cw;
    if (cv.height !== ch) cv.height = ch;
    var ctx = cv.getContext("2d");
    if (!ctx) return;
    var c = cropRect(s.natW, s.natH, slotRatio(), s.zoom, s.u, s.v);
    ctx.drawImage(s.src, c.sx, c.sy, c.sw, c.sh, 0, 0, cw, ch);
  }

  function revokeSlot(i) {
    if (slots[i]) { try { URL.revokeObjectURL(slots[i].url); } catch (e) { /* abaikan */ } slots[i] = null; }
  }

  function filledCount() {
    var n = 0;
    for (var i = 0; i < gridCount; i++) if (slots[i]) n++;
    return n;
  }

  function updatePhotoCount() {
    $("photoCount").textContent = filledCount() + " dari " + gridCount + " foto terisi";
  }

  function updateTools() {
    var tools = $("photoTools");
    if (selected < 0 || selected >= gridCount || !slots[selected]) { tools.classList.add("hidden"); return; }
    tools.classList.remove("hidden");
    $("photoToolLabel").textContent = "Foto " + (selected + 1);
    $("zoomRange").value = String(slots[selected].zoom);
  }

  function selectSlot(i) {
    selected = i;
    for (var k = 0; k < gridCount; k++) {
      var el = slotEl(k);
      if (el) el.classList.toggle("is-selected", k === i && !!slots[k]);
    }
    updateTools();
  }

  // ---- geser & zoom ----
  function panTo(i, startU, startV, dx, dy) {
    var s = slots[i]; if (!s) return;
    var c = cropRect(s.natW, s.natH, slotRatio(), s.zoom, startU, startV);
    var d = viewDims(i), scale = d.fw / c.sw;             // px layar per px foto
    var rangeX = s.natW - c.sw, rangeY = s.natH - c.sh;
    var sx = clamp(startU * rangeX - dx / scale, 0, rangeX);
    var sy = clamp(startV * rangeY - dy / scale, 0, rangeY);
    s.u = rangeX > 0.0001 ? sx / rangeX : 0.5;
    s.v = rangeY > 0.0001 ? sy / rangeY : 0.5;
    drawSlot(i);
  }

  /** Ubah zoom dengan titik tengah tampilan tetap di tempat. */
  function setZoom(i, zoom) {
    var s = slots[i]; if (!s) return;
    zoom = clamp(zoom, 1, ZOOM_MAX);
    var c0 = cropRect(s.natW, s.natH, slotRatio(), s.zoom, s.u, s.v);
    var cx = c0.sx + c0.sw / 2, cy = c0.sy + c0.sh / 2;
    var c1 = cropRect(s.natW, s.natH, slotRatio(), zoom, 0, 0);
    var rangeX = s.natW - c1.sw, rangeY = s.natH - c1.sh;
    var sx = clamp(cx - c1.sw / 2, 0, rangeX), sy = clamp(cy - c1.sh / 2, 0, rangeY);
    s.zoom = zoom;
    s.u = rangeX > 0.0001 ? sx / rangeX : 0.5;
    s.v = rangeY > 0.0001 ? sy / rangeY : 0.5;
    drawSlot(i);
    if (i === selected) $("zoomRange").value = String(zoom);
  }

  function resetSlot(i) {
    var s = slots[i]; if (!s) return;
    s.zoom = 1; s.u = 0.5; s.v = 0.5;
    drawSlot(i);
    if (i === selected) $("zoomRange").value = "1";
  }

  // ---- tukar posisi ----
  function slotIndexAt(x, y) {
    for (var k = 0; k < gridCount; k++) {
      var el = slotEl(k); if (!el) continue;
      var r = el.getBoundingClientRect();
      if (r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return k;
    }
    return -1;
  }

  function swapSlots(a, b) {
    var t = slots[a]; slots[a] = slots[b]; slots[b] = t;
  }

  function attachPhotoGestures(i, el, cv) {
    var pointers = {};            // pointerId -> {x, y}
    var pan = null;               // {x, y, u, v}
    var pinch = null;             // {d0, z0}
    var pressTimer = null, lifting = false, swapTarget = -1, moved = false;

    function count() { return Object.keys(pointers).length; }
    function dist() { var k = Object.keys(pointers); var a = pointers[k[0]], b = pointers[k[1]]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; }
    function clearTimer() { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } }
    function clearSwapMarks() { for (var k = 0; k < gridCount; k++) { var e = slotEl(k); if (e) e.classList.remove("is-swap-target"); } }
    function finish() {
      clearTimer(); clearSwapMarks();
      el.classList.remove("is-lifting");
      lifting = false; pan = null; pinch = null; swapTarget = -1; pointers = {};
    }

    cv.addEventListener("pointerdown", function (e) {
      if (e.button) return;
      e.preventDefault();
      try { if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId); } catch (err) { /* abaikan */ }
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      moved = false;
      selectSlot(i);
      var s = slots[i];
      if (count() === 1) {
        pan = { x: e.clientX, y: e.clientY, u: s.u, v: s.v };
        clearTimer();
        pressTimer = setTimeout(function () {                // tahan tanpa bergeser -> mode tukar posisi
          pressTimer = null;
          if (count() === 1 && !moved) {
            lifting = true; pan = null;
            el.classList.add("is-lifting");
            try { if (navigator.vibrate) navigator.vibrate(25); } catch (err) { /* abaikan */ }
          }
        }, LONG_PRESS_MS);
      } else if (count() === 2) {                            // dua jari -> cubit untuk zoom
        clearTimer(); pan = null; lifting = false; el.classList.remove("is-lifting");
        pinch = { d0: dist(), z0: s.zoom };
      }
    });

    cv.addEventListener("pointermove", function (e) {
      if (!pointers[e.pointerId]) return;
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var s = slots[i]; if (!s) return;
      if (pinch && count() === 2) { setZoom(i, pinch.z0 * dist() / pinch.d0); return; }
      if (lifting) {
        var t = slotIndexAt(e.clientX, e.clientY);
        if (t !== swapTarget) {
          clearSwapMarks(); swapTarget = t;
          var te = t >= 0 && t !== i ? slotEl(t) : null;
          if (te) te.classList.add("is-swap-target");
        }
        return;
      }
      if (pan) {
        var dx = e.clientX - pan.x, dy = e.clientY - pan.y;
        if (!moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) { moved = true; clearTimer(); }
        if (moved) panTo(i, pan.u, pan.v, dx, dy);
      }
    });

    function up(e) {
      if (!pointers[e.pointerId]) return;
      var wasLifting = lifting, target = swapTarget;
      delete pointers[e.pointerId];
      if (pinch) { pinch = null; pan = null; clearTimer(); if (count() === 0) finish(); return; }
      if (count() > 0) return;
      finish();
      if (wasLifting && target >= 0 && target !== i) {
        swapSlots(i, target);
        selected = target;
        renderSlots();
      }
    }
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", function (e) { if (pointers[e.pointerId]) { delete pointers[e.pointerId]; finish(); } });

    cv.addEventListener("wheel", function (e) {
      e.preventDefault();
      selectSlot(i);
      var s = slots[i]; if (!s) return;
      setZoom(i, s.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
  }

  function buildSlot(i) {
    var slot = document.createElement("div");
    slot.className = "photo-slot";
    slot.setAttribute("data-slot", String(i));
    var data = slots[i];

    if (data) {
      slot.classList.add("is-filled");
      slot.setAttribute("aria-label", "Foto " + (i + 1) + ": " + data.name);
      var cv = document.createElement("canvas");
      cv.setAttribute("aria-hidden", "true");
      slot.appendChild(cv);

      var btns = document.createElement("div");
      btns.className = "photo-slot__btns";
      var ganti = document.createElement("button");
      ganti.type = "button"; ganti.className = "photo-slot__btn photo-slot__btn--swap";
      ganti.setAttribute("aria-label", "Ganti foto " + (i + 1)); ganti.title = "Ganti foto";
      ganti.innerHTML = '<i class="fa-regular fa-image"></i>';
      var hapus = document.createElement("button");
      hapus.type = "button"; hapus.className = "photo-slot__btn photo-slot__btn--remove";
      hapus.setAttribute("aria-label", "Hapus foto " + (i + 1)); hapus.title = "Hapus foto";
      hapus.textContent = "×";
      [ganti, hapus].forEach(function (b) {
        b.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
      });
      ganti.addEventListener("click", function (e) { e.stopPropagation(); openPicker(i); });
      hapus.addEventListener("click", function (e) {
        e.stopPropagation();
        revokeSlot(i);
        if (selected === i) selected = -1;
        renderSlots();
      });
      btns.appendChild(ganti); btns.appendChild(hapus);
      slot.appendChild(btns);
      attachPhotoGestures(i, slot, cv);
    } else {
      slot.tabIndex = 0;
      slot.setAttribute("role", "button");
      slot.setAttribute("aria-label", "Foto " + (i + 1) + ": kosong. Klik untuk mengunggah.");
      slot.innerHTML =
        '<div class="photo-slot__icon">↑</div>' +
        '<div class="photo-slot__num">Foto ' + (i + 1) + '</div>' +
        '<div class="photo-slot__text">Klik atau tarik &amp; lepas foto</div>';
      slot.addEventListener("click", function () { openPicker(i); });
      slot.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(i); }
      });
    }

    // Tarik & lepas file foto ke kotak ini (kotak kosong maupun terisi)
    ["dragenter", "dragover"].forEach(function (ev) {
      slot.addEventListener(ev, function (e) { e.preventDefault(); slot.classList.add("is-dragover"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      slot.addEventListener(ev, function (e) { e.preventDefault(); slot.classList.remove("is-dragover"); });
    });
    slot.addEventListener("drop", function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) placeFiles(e.dataTransfer.files, i);
    });
    return slot;
  }

  function renderSlots() {
    var wrap = $("photoSlots");
    wrap.className = "doc-frame g-" + gridCount;
    wrap.innerHTML = "";
    for (var i = 0; i < gridCount; i++) wrap.appendChild(buildSlot(i));
    for (var j = 0; j < gridCount; j++) if (slots[j]) drawSlot(j);
    updatePhotoCount();
    selectSlot(selected >= gridCount ? -1 : selected);
  }

  function openPicker(i) {
    targetSlot = i;
    $("fileFoto").click();
  }

  /** Baca file foto -> { src, natW, natH }. Foto sangat besar diperkecil dulu supaya ringan di HP. */
  function loadPhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        if (!w || !h) { reject(new Error("ukuran foto tidak terbaca")); return; }
        var src = img, nw = w, nh = h, big = Math.max(w, h);
        if (big > MAX_SOURCE_PX) {
          var k = MAX_SOURCE_PX / big;
          nw = Math.max(1, Math.round(w * k)); nh = Math.max(1, Math.round(h * k));
          var c = document.createElement("canvas"); c.width = nw; c.height = nh;
          var cx = c.getContext("2d"); if (cx) { cx.drawImage(img, 0, 0, nw, nh); src = c; }
        }
        resolve({ name: file.name, src: src, url: url, natW: nw, natH: nh, zoom: 1, u: 0.5, v: 0.5 });
      };
      img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) { /* abaikan */ } reject(new Error("tidak bisa dibuka")); };
      img.src = url;
    });
  }

  function firstEmptyVisible() {
    for (var j = 0; j < gridCount; j++) if (!slots[j]) return j;
    return -1;
  }

  /** Taruh foto mulai dari kotak "start" (foto pertama mengganti isinya), sisanya ke kotak kosong berikutnya. */
  async function placeFiles(fileList, start) {
    var files = Array.prototype.slice.call(fileList);
    var heic = 0, notPhoto = 0, failed = 0, overflow = 0, placed = 0, first = true;
    for (var k = 0; k < files.length; k++) {
      var f = files[k];
      if (isHeic(f)) { heic++; continue; }
      if (!isImageFile(f)) { notPhoto++; continue; }
      var idx;
      if (first) idx = start; else idx = firstEmptyVisible();
      if (idx === -1) { overflow++; continue; }
      var data;
      try { data = await loadPhoto(f); } catch (e) { failed++; continue; }
      first = false;
      revokeSlot(idx);
      slots[idx] = data;
      selected = idx;
      placed++;
    }
    if (heic) toast("Format HEIC/HEIF tidak didukung. Gunakan foto JPG atau PNG.", "error");
    if (notPhoto) toast(notPhoto + " file dilewati karena bukan foto.", "warn");
    if (failed) toast(failed + " foto tidak bisa dibuka (format tidak didukung browser).", "warn");
    if (overflow) toast(overflow + " foto tidak muat: jumlah kotak hanya " + gridCount + ".", "warn");
    if (placed) renderSlots();
  }

  function setGrid(n) {
    gridCount = n;
    slots.forEach(function (s) { if (s) { s.zoom = 1; s.u = 0.5; s.v = 0.5; } }); // bentuk bingkai berubah -> posisi dikembalikan ke tengah
    document.querySelectorAll("#gridPicker .grid-opt").forEach(function (b) {
      var on = Number(b.getAttribute("data-grid")) === n;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    });
    renderSlots();
  }

  function initPhotoGrid() {
    var input = $("fileFoto");
    input.addEventListener("change", function () {
      if (input.files && input.files.length) placeFiles(input.files, targetSlot);
      input.value = ""; // supaya foto yang sama bisa dipilih ulang
    });
    document.querySelectorAll("#gridPicker .grid-opt").forEach(function (b) {
      b.addEventListener("click", function () { setGrid(Number(b.getAttribute("data-grid"))); });
    });
    $("zoomRange").addEventListener("input", function () { if (selected >= 0) setZoom(selected, parseFloat($("zoomRange").value)); });
    $("btnZoomIn").addEventListener("click", function () { if (selected >= 0 && slots[selected]) setZoom(selected, slots[selected].zoom * 1.15); });
    $("btnZoomOut").addEventListener("click", function () { if (selected >= 0 && slots[selected]) setZoom(selected, slots[selected].zoom / 1.15); });
    $("btnResetFoto").addEventListener("click", function () { if (selected >= 0) resetSlot(selected); });
    renderSlots();
  }

  /** Nama file foto pada kotak yang sedang tampil (null = kosong). */
  function getPhotoSlots() {
    return slots.slice(0, gridCount).map(function (s) { return s ? s.name : null; });
  }

  /** Foto jadi (JPEG, sudah dipotong sesuai bingkai, resolusi cetak) untuk satu kotak. */
  function exportSlotJpeg(i) {
    var s = slots[i];
    var ow = Math.round(slotWpt() * EXPORT_DPI / 72), oh = Math.round(slotHpt() * EXPORT_DPI / 72);
    var c = cropRect(s.natW, s.natH, slotWpt() / slotHpt(), s.zoom, s.u, s.v);
    var cv = document.createElement("canvas"); cv.width = ow; cv.height = oh;
    var ctx = cv.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, ow, oh);
    ctx.drawImage(s.src, c.sx, c.sy, c.sw, c.sh, 0, 0, ow, oh);
    return new Promise(function (resolve, reject) {
      cv.toBlob(function (blob) {
        if (!blob) { reject(new Error("gagal membuat foto")); return; }
        blob.arrayBuffer().then(function (buf) { resolve(new Uint8Array(buf)); }, reject);
      }, "image/jpeg", 0.88);
    });
  }

  /** Seluruh data satu hari + foto jadi — dipakai tahap penyimpanan nanti. */
  async function exportEntry() {
    var fotos = [];
    if (!liburOn) {
      for (var i = 0; i < gridCount; i++) fotos.push(slots[i] ? await exportSlotJpeg(i) : null);
    }
    return {
      tanggal: $("tanggal").value, libur: liburOn,
      rencana: liburOn ? ["LIBUR"] : getRencanaKerjaList(),
      realisasi: liburOn ? "YA" : getRealisasi(),
      grid: gridCount, fotos: fotos
    };
  }

  // Dibuka untuk tahap penyimpanan nanti (belum dipakai halaman lain).
  window.RenwasPerHari = {
    getRencanaKerjaList: getRencanaKerjaList,
    getRealisasi: getRealisasi,
    isLibur: function () { return liburOn; },
    getRencanaLines: rencanaLinesUsed,
    /** Data satu hari — dipakai tahap penyimpanan nanti. Saat Libur: rencana "LIBUR", tanpa foto. */
    getEntry: function () {
      return {
        tanggal: $("tanggal").value,
        libur: liburOn,
        rencana: liburOn ? ["LIBUR"] : getRencanaKerjaList(),
        realisasi: liburOn ? "YA" : getRealisasi(),
        grid: gridCount,
        foto: liburOn ? [] : getPhotoSlots()
      };
    },
    getPhotoSlots: getPhotoSlots,
    exportEntry: exportEntry,
    getGridCount: function () { return gridCount; },
    _cropRect: cropRect,
    /** Hanya untuk pengujian: keadaan satu kotak foto. */
    _slot: function (i) { var s = slots[i]; return s ? { name: s.name, natW: s.natW, natH: s.natH, zoom: s.zoom, u: s.u, v: s.v } : null; }
  };

  // ---------- Init ----------
  /** Menu RENWAS khusus Kepala Stasiun (jabatan "KS"). */
  function isKepalaStasiun() {
    try {
      var u = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY));
      return !!u && String(u.jabatan || "").trim().toUpperCase() === "KS";
    } catch (e) { return false; }
  }

  document.addEventListener("DOMContentLoaded", function () {
    loadIdentity();

    if (!isKepalaStasiun()) {
      $("aksesDitolak").classList.remove("hidden");
      $("stepperNav").classList.add("hidden");
      $("mainFormArea").classList.add("hidden");
      return; // bukan KS: tidak ada fitur yang diaktifkan
    }

    $("tanggal").addEventListener("input", function () { setFieldError("field-tanggal", "tanggal", !$("tanggal").value); });
    // Satu pendengar untuk kolom pertama maupun kolom tambahan
    $("rencanaList").addEventListener("input", function () {
      var over = updateRencanaMeter();
      if (!over) refreshRencanaError();
    });
    $("liburToggle").addEventListener("change", function () { setLibur($("liburToggle").checked); });
    updateRencanaMeter();
    $("btnTambahRencana").addEventListener("click", addRencanaRow);

    $("btnLanjut").addEventListener("click", function () { if (validateStep1()) goToStep(2); });
    $("btnKembali").addEventListener("click", function () { goToStep(1); });

    initPhotoGrid();
  });
})();
