/* =========================================================================
   RENWAS — Per Hari (Pencatatan Pengawasan Kepala Stasiun)
   Halaman ini berdiri sendiri (dimuat di iframe dashboard) dan TIDAK
   memanggil/menyentuh kode menu lain. Langkah:
     1. Data RENWAS : Tanggal, Rencana Kerja, Realisasi (YA/TIDAK, default YA)
     2. Unggah Foto : foto RENWAS, semua format foto
   Penyimpanan ke backend belum ada (dibahas di tahap berikutnya) — foto
   untuk sementara hanya ditampung di browser.
   ========================================================================= */
(function () {
  "use strict";

  var SESSION_STORAGE_KEY = "imoUser";
  var IMAGE_EXTENSIONS = ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "avif", "bmp", "tif", "tiff",
    "heic", "heif", "svg", "ico", "raw", "dng", "cr2", "nef", "arw"];

  var photos = []; // { id, file, url }
  var photoSeq = 0;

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
    if (n === 2) updateSummaryBadge();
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
    badge.textContent = formatTanggal(tgl) + " • Realisasi: " + getRealisasi();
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
  }

  function refreshRencanaError() {
    var kosong = getRencanaKerjaList().length === 0;
    setFieldError("field-rencanaKerja", "rencanaKerja", kosong);
  }

  function addRencanaRow() {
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

  function validateStep1() {
    var tanggal = $("tanggal").value;
    var rencana = getRencanaKerjaList();
    setFieldError("field-tanggal", "tanggal", !tanggal);
    setFieldError("field-rencanaKerja", "rencanaKerja", rencana.length === 0);
    if (!tanggal || rencana.length === 0) {
      toast("Lengkapi data RENWAS terlebih dahulu.", "error");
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

  function renderPhotos() {
    var grid = $("photoGrid");
    grid.innerHTML = "";
    photos.forEach(function (p) {
      var item = document.createElement("div");
      item.className = "photo-item";

      var frame = document.createElement("div");
      frame.className = "photo-item__frame";

      var img = document.createElement("img");
      img.alt = p.file.name;
      img.src = p.url;
      img.addEventListener("error", function () {
        // Format yang tidak bisa dipratinjau browser (mis. HEIC/RAW): tampilkan ikon + jenis file.
        frame.innerHTML = "";
        var fb = document.createElement("div");
        fb.className = "photo-item__fallback";
        fb.innerHTML = '<i class="fa-regular fa-image"></i>';
        var lbl = document.createElement("span");
        lbl.textContent = fileExt(p.file);
        fb.appendChild(lbl);
        frame.appendChild(fb);
        frame.appendChild(removeBtn);
      });
      frame.appendChild(img);

      var removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "thumb__remove";
      removeBtn.setAttribute("aria-label", "Hapus foto");
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", function () { removePhoto(p.id); });
      frame.appendChild(removeBtn);

      var name = document.createElement("div");
      name.className = "photo-item__name";
      name.textContent = p.file.name;
      name.title = p.file.name;

      item.appendChild(frame);
      item.appendChild(name);
      grid.appendChild(item);
    });

    var count = $("photoCount");
    if (photos.length) {
      count.textContent = photos.length + " foto dipilih";
      count.classList.remove("hidden");
    } else {
      count.classList.add("hidden");
    }
  }

  function addFiles(fileList) {
    var rejected = 0, added = 0;
    Array.prototype.forEach.call(fileList, function (file) {
      if (!isImageFile(file)) { rejected++; return; }
      photos.push({ id: ++photoSeq, file: file, url: URL.createObjectURL(file) });
      added++;
    });
    if (rejected) toast(rejected + " file dilewati karena bukan foto.", "warn");
    if (added) renderPhotos();
  }

  function removePhoto(id) {
    var idx = photos.findIndex(function (p) { return p.id === id; });
    if (idx === -1) return;
    URL.revokeObjectURL(photos[idx].url);
    photos.splice(idx, 1);
    renderPhotos();
  }

  function initDropzone() {
    var dz = $("dzFoto");
    var input = $("fileFoto");

    dz.addEventListener("click", function () { input.click(); });
    dz.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); }
    });
    input.addEventListener("change", function () {
      if (input.files && input.files.length) addFiles(input.files);
      input.value = ""; // supaya foto yang sama bisa dipilih ulang setelah dihapus
    });

    ["dragenter", "dragover"].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add("is-dragover"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove("is-dragover"); });
    });
    dz.addEventListener("drop", function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
    });
  }

  // Dibuka untuk tahap penyimpanan nanti (belum dipakai halaman lain).
  window.RenwasPerHari = {
    getRencanaKerjaList: getRencanaKerjaList,
    getRealisasi: getRealisasi
  };

  // ---------- Init ----------
  document.addEventListener("DOMContentLoaded", function () {
    loadIdentity();

    $("tanggal").addEventListener("input", function () { setFieldError("field-tanggal", "tanggal", !$("tanggal").value); });
    $("rencanaKerja").addEventListener("input", refreshRencanaError);
    $("btnTambahRencana").addEventListener("click", addRencanaRow);

    $("btnLanjut").addEventListener("click", function () { if (validateStep1()) goToStep(2); });
    $("btnKembali").addEventListener("click", function () { goToStep(1); });

    initDropzone();
  });
})();
