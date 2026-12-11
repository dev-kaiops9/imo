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
  var IMAGE_EXTENSIONS = ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "avif", "bmp", "tif", "tiff",
    "heic", "heif", "svg", "ico", "raw", "dng", "cr2", "nef", "arw"];

  // ---- Ukuran kolom Rencana Kerja pada tabel A4 (HARUS sama dengan pembuat PDF nanti) ----
  var RENCANA_MAX_LINES = 8;                                   // maksimal baris tampilan per tabel
  var RENCANA_FONT_PX = 13.33;                                 // ~10 pt
  var RENCANA_FONT = "Arial, Helvetica, sans-serif";
  var RENCANA_WIDTH_PX = 185;                                  // lebar teks di dalam sel (± 49 mm)
  var RENCANA_PREFIX = "- ";                                   // awalan otomatis tiap butir

  var liburOn = false;
  var MAX_SLOTS = 4;
  var gridCount = 1;                     // jumlah kotak foto yang tampil (1-4)
  var slots = [null, null, null, null];  // tiap kotak: null atau { file, url }
  var targetSlot = 0;                    // kotak yang sedang dipilih untuk diisi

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

  // ---------- Langkah 2: upload foto ----------
  function isImageFile(file) {
    if (file.type && file.type.indexOf("image/") === 0) return true;
    var name = String(file.name || "");
    var dot = name.lastIndexOf(".");
    var ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
    return IMAGE_EXTENSIONS.indexOf(ext) !== -1; // mis. HEIC di Windows sering tanpa MIME type
  }

  function fileExt(file) {
    var name = String(file.name || "");
    var dot = name.lastIndexOf(".");
    return dot >= 0 ? name.slice(dot + 1).toUpperCase() : "FOTO";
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

  function buildSlot(i) {
    var slot = document.createElement("div");
    slot.className = "photo-slot";
    slot.tabIndex = 0;
    slot.setAttribute("role", "button");
    slot.setAttribute("data-slot", String(i));
    var data = slots[i];

    if (data) {
      slot.classList.add("is-filled");
      slot.setAttribute("aria-label", "Foto " + (i + 1) + ": " + data.file.name + ". Klik untuk mengganti.");

      var removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "thumb__remove";
      removeBtn.setAttribute("aria-label", "Hapus foto " + (i + 1));
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        revokeSlot(i);
        renderSlots();
      });

      var img = document.createElement("img");
      img.className = "photo-slot__img";
      img.alt = data.file.name;
      img.src = data.url;
      img.addEventListener("error", function () {
        // Format yang tidak bisa dipratinjau browser (mis. HEIC/RAW): ikon + jenis file.
        var fb = document.createElement("div");
        fb.className = "photo-slot__fallback";
        fb.innerHTML = '<i class="fa-regular fa-image"></i>';
        var lbl = document.createElement("span");
        lbl.textContent = fileExt(data.file);
        fb.appendChild(lbl);
        if (img.parentNode) img.parentNode.replaceChild(fb, img);
      });

      var name = document.createElement("div");
      name.className = "photo-slot__name";
      name.textContent = data.file.name;
      name.title = data.file.name;

      slot.appendChild(img);
      slot.appendChild(name);
      slot.appendChild(removeBtn);
    } else {
      slot.setAttribute("aria-label", "Foto " + (i + 1) + ": kosong. Klik untuk mengunggah.");
      slot.innerHTML =
        '<div class="photo-slot__icon">↑</div>' +
        '<div class="photo-slot__num">Foto ' + (i + 1) + '</div>' +
        '<div class="photo-slot__text">Klik atau tarik &amp; lepas foto</div>';
    }

    slot.addEventListener("click", function () { openPicker(i); });
    slot.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(i); }
    });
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
    wrap.className = "photo-slots cols-" + (gridCount === 4 ? 2 : gridCount);
    wrap.innerHTML = "";
    for (var i = 0; i < gridCount; i++) wrap.appendChild(buildSlot(i));
    updatePhotoCount();
  }

  function openPicker(i) {
    targetSlot = i;
    $("fileFoto").click();
  }

  /** Taruh foto mulai dari kotak "start", lanjut ke kotak kosong berikutnya yang tampil. */
  function placeFiles(fileList, start) {
    var files = Array.prototype.slice.call(fileList);
    var rejected = 0, overflow = 0, placed = 0;
    var valid = files.filter(function (f) { if (isImageFile(f)) return true; rejected++; return false; });

    valid.forEach(function (file, k) {
      var idx;
      if (k === 0) {
        idx = start;                       // foto pertama: tepat di kotak yang diklik (mengganti isinya)
      } else {
        idx = -1;
        for (var j = 0; j < gridCount; j++) {
          if (!slots[j]) { idx = j; break; } // foto berikutnya: kotak kosong pertama
        }
      }
      if (idx === -1) { overflow++; return; }
      revokeSlot(idx);
      slots[idx] = { file: file, url: URL.createObjectURL(file) };
      placed++;
    });

    if (rejected) toast(rejected + " file dilewati karena bukan foto.", "warn");
    if (overflow) toast(overflow + " foto tidak muat: jumlah kotak hanya " + gridCount + ".", "warn");
    if (placed) renderSlots();
  }

  function setGrid(n) {
    gridCount = n;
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
    renderSlots();
  }

  /** Foto pada kotak yang sedang tampil (urut sesuai kotak; kotak kosong = null). */
  function getPhotoSlots() {
    return slots.slice(0, gridCount).map(function (s) { return s ? s.file : null; });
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
    getGridCount: function () { return gridCount; }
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
