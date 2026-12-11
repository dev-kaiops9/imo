/**
 * bulanan.js
 * -----------------------------------------------------------------------
 * Logika halaman "IMO - Per Bulan":
 *  1. Dropdown Bulan & Tahun (untuk cover + filter daftar PDF tersimpan).
 *  2. Upload SmartCard (lihat SmartcardWidget, poin 2b) & Upload Daftar
 *     Hadir (UploadSingle) — 1 foto masing-masing.
 *  2b. SmartCard bersifat 1 file per pegawai, DIPAKAI ULANG lintas bulan
 *     (beda dengan Daftar Hadir yang wajib upload baru tiap bulan). Saat
 *     halaman dibuka, SmartcardWidget.checkExisting() cek ke backend
 *     (action "cekSmartcard") apakah pegawai ini sudah punya SmartCard
 *     tersimpan di Drive — kalau ada, widget langsung terisi otomatis
 *     (tanpa perlu upload ulang) dan tombol "Lihat SmartCard" muncul,
 *     membuka popup preview dengan tombol "Perbarui SmartCard" / "Kembali".
 *     Foto SmartCard baru/hasil "Perbarui" baru benar-benar dikirim &
 *     ditimpa ke Drive saat "Unduh IMO" diklik (lihat
 *     SmartcardWidget.getUploadPayload()).
 *  3. Daftar PDF Tersimpan bulan/tahun terpilih (sumber: action backend
 *     "cekPdfTersimpan", sama seperti dipakai widget "PDF Tersimpan" di
 *     sidebar kanan dashboard) — diurutkan tanggal termuda dulu, lalu
 *     Dinas Pagi -> Siang -> Malam pada tanggal yang sama.
 *  4. Tombol "Unduh IMO": menggabungkan Cover + SmartCard (landscape) +
 *     Daftar Hadir + seluruh PDF tersimpan di atas menjadi SATU file PDF
 *     (pakai pdf-lib), lalu mengirimkannya ke backend untuk disimpan ke
 *     Google Drive dengan struktur folder yang SAMA seperti menu Per Hari:
 *     {DRIVE_ROOT_FOLDER}/{Stasiun}/{Jabatan}/{NIPP}/ — SmartCard (kalau
 *     baru/berubah) ikut disimpan pada request yang sama, tapi ke folder
 *     TERPISAH: {DRIVE_ROOT_FOLDER}/{Stasiun}/{Jabatan}/{NIPP}/SmartCard/
 *
 * CATATAN PENTING (backend):
 * Pengiriman ke backend memakai action "simpanImoBulanan" & "cekSmartcard"
 * (lihat objek Api di bawah) — keduanya HARUS ada di Google Apps Script
 * (Code.gs), sudah ditambahkan dengan pola yang sama seperti action
 * "simpanData" (dipakai menu Per Hari).
 * -----------------------------------------------------------------------
 */

const SESSION_STORAGE_KEY = "imoUser";
const BULAN_LIST = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];
const DINAS_ORDER = { "Pagi": 0, "Siang": 1, "Malam": 2 };

/**
 * Susun nama file rekap bulanan: (BULAN)_STA (STASIUN)_(NAMA)_(JABATAN)_(NIPP).pdf
 * Contoh: AGUSTUS_STA GLENMORE_BUDI SANTOSO_PPKA_69123.pdf
 * Semua bagian teks (bulan/stasiun/nama/jabatan) diseragamkan ke huruf besar.
 *
 * BARU — parameter opsional `stasiunOverride`: dipakai saat mode
 * "Stasiun Tempat Wakilan" supaya nama file memakai stasiun yang dipilih
 * di dropdown Stasiun Tempat Wakilan (BulananMode.stasiunWakilan), BUKAN
 * stasiun kedudukan asli user (user.stasiun). Kalau kosong/undefined
 * (mode Kedudukan), perilaku persis seperti sebelumnya (pakai user.stasiun).
 */
function buildNamaFileBulanan_(bulanNama, user, stasiunOverride) {
  const up = (v) => String(v || "").trim().toUpperCase();
  const stasiunFile = String(stasiunOverride || "").trim() || user.stasiun;
  return `${up(bulanNama)}_STA ${up(stasiunFile)}_${up(user.nama)}_${up(user.jabatan)}_${up(user.nipp)}.pdf`;
}

/**
 * Trigger unduhan file PDF langsung dari browser, terpisah dari proses
 * simpan ke Google Drive.
 *
 * PERBAIKAN: sebelumnya fungsi ini menerima base64 lalu men-decode-nya
 * lewat atob() + menyalin byte SATU-SATU ke `new Array()` biasa (bukan
 * typed array). Untuk PDF gabungan bulanan yang bisa puluhan-ratusan MB,
 * itu artinya browser harus mengalokasikan Array JS dengan puluhan-ratusan
 * JUTA elemen angka — tiap elemen makan memori jauh lebih besar dari 1
 * byte, jadi total alokasinya bisa berkali-kali lipat ukuran file
 * sebenarnya. Inilah penyebab utama error "allocation size overflow".
 *
 * Sekarang fungsi ini menerima `bytes` (Uint8Array hasil out.save() di
 * PdfBulanan.build) LANGSUNG, tanpa lewat base64 sama sekali — Blob bisa
 * dibuat langsung dari Uint8Array, jadi tidak ada decode/alokasi ekstra.
 */
function downloadPdfBytes_(bytes, fileName) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------
// Toast & Busy overlay (pola sama dengan menu Per Hari)
// ---------------------------------------------------------------------
const Toast = {
  el: null,
  init() { this.el = document.getElementById("toastStack"); },
  show(message, kind = "info") {
    if (!this.el) this.init();
    const item = document.createElement("div");
    const tone = {
      info: "bg-slate-800",
      warn: "bg-amber-600",
      error: "bg-rose-600",
      success: "bg-emerald-600",
    }[kind] || "bg-slate-800";
    item.className = `${tone} text-white text-xs font-medium px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2 transition-all duration-300`;
    item.style.marginTop = "8px";
    item.innerHTML = `<i class="fa-solid fa-circle-info"></i><span>${message}</span>`;
    this.el.appendChild(item);
    setTimeout(() => {
      item.style.opacity = "0";
      item.style.transform = "translateY(6px)";
      setTimeout(() => item.remove(), 300);
    }, 3500);
  },
};

const Busy = {
  show(text, opts) {
    document.getElementById("busyText").textContent = text || "MEMPROSES…";
    document.getElementById("busyOverlay").classList.add("is-open");
    const showProgress = !!(opts && opts.progress);
    document.getElementById("busyProgressWrap").classList.toggle("hidden", !showProgress);
    if (showProgress) this.setProgress(0);
  },
  setProgress(pct) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    document.getElementById("busyProgressFill").style.width = clamped + "%";
    document.getElementById("busyProgressPct").textContent = clamped + "%";
  },
  hide() { document.getElementById("busyOverlay").classList.remove("is-open"); },
};

// ---------------------------------------------------------------------
// Sesi Login (dibaca dari localStorage "imoUser" milik dashboard IMO
// Tools — halaman ini dimuat sebagai iframe pada origin yang sama).
// ---------------------------------------------------------------------
const Session = {
  current: null,

  load() {
    this.current = this._read();

    const banner = document.getElementById("identityBanner");
    const notLoggedIn = document.getElementById("notLoggedInPanel");
    const mainFormArea = document.getElementById("mainFormArea");

    if (this.current) {
      document.getElementById("idNama").textContent = this.current.nama || "-";
      document.getElementById("idNipp").textContent = this.current.nipp || "-";
      document.getElementById("idJabatan").textContent = this.current.jabatan || "-";
      document.getElementById("idStasiun").textContent = this.current.stasiun || "-";
      banner.classList.remove("hidden");
      notLoggedIn.classList.add("hidden");
      mainFormArea.classList.remove("hidden");
      return true;
    }

    banner.classList.add("hidden");
    mainFormArea.classList.add("hidden");
    notLoggedIn.classList.remove("hidden");
    return false;
  },

  _read() {
    try {
      const raw = window.parent && window.parent !== window
        ? window.parent.sessionStorage.getItem(SESSION_STORAGE_KEY)
        : sessionStorage.getItem(SESSION_STORAGE_KEY);
      const user = JSON.parse(raw);
      if (user && user.nama && user.nipp) return user;
    } catch (err) { /* sesi rusak -> anggap belum login */ }
    return null;
  },
};

// ---------------------------------------------------------------------
// Upload foto tunggal (Daftar Hadir) — pola sama dengan UploadField di
// menu Per Hari, tapi cuma 1 foto. SmartCard PUNYA MODUL SENDIRI
// (SmartcardWidget, di bawah) karena state-nya lebih kompleks: bisa
// "sudah tersimpan dari Drive" (tidak wajib upload ulang), bukan cuma
// "sudah dipilih / belum".
// ---------------------------------------------------------------------
const UploadSingle = {
  state: { daftarHadir: null },

  init() {
    this._wire("dzDaftarHadir", "fileDaftarHadir", "thumbDaftarHadir", "daftarHadir");
  },

  _wire(dzId, inputId, thumbId, stateKey) {
    const dz = document.getElementById(dzId);
    const input = document.getElementById(inputId);
    const thumbWrap = document.getElementById(thumbId);
    if (!dz || !input || !thumbWrap) return;

    const openPicker = () => input.click();
    dz.addEventListener("click", openPicker);
    dz.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); }
    });

    input.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) this._handleFile(file, stateKey, thumbWrap, dz);
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add("is-dragover"); });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove("is-dragover"); });
    });
    dz.addEventListener("drop", (e) => {
      const file = e.dataTransfer.files[0];
      if (file) this._handleFile(file, stateKey, thumbWrap, dz);
    });
  },

  async _handleFile(file, stateKey, thumbWrap, dz) {
    if (!file.type.startsWith("image/")) { Toast.show("File yang dipilih bukan gambar.", "error"); return; }
    if (file.size > 8 * 1024 * 1024) { Toast.show("Ukuran foto maksimal 8MB.", "error"); return; }

    const dataUrl = await this._readAsDataURL(file);
    this.state[stateKey] = { file, dataUrl, mimeType: file.type, fileName: file.name };

    dz.classList.remove("is-invalid");
    const errEl = document.getElementById("err-daftarHadir");
    if (errEl) errEl.closest(".field").classList.remove("has-error");

    thumbWrap.innerHTML = `
      <div class="thumb">
        <img src="${dataUrl}" alt="${file.name}" />
        <button type="button" class="thumb__remove" aria-label="Hapus foto">✕</button>
      </div>`;
    thumbWrap.querySelector(".thumb__remove").addEventListener("click", (e) => {
      e.stopPropagation();
      this.state[stateKey] = null;
      thumbWrap.innerHTML = "";
    });
  },

  _readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  },
};

// ---------------------------------------------------------------------
// Widget SmartCard — beda dari UploadSingle karena punya 3 kemungkinan
// tampilan (checking / wajib upload / sudah tersimpan) dan popup preview
// dengan tombol "Perbarui SmartCard".
//
// state.data  : { dataUrl, mimeType, fileName } | null — foto yang aktif
//               dipakai saat ini (dari Drive ATAU dari pilihan baru user).
// state.isNew : true kalau state.data ini BARU dipilih user (upload
//               pertama kali / hasil "Perbarui SmartCard") — dipakai
//               Api.simpanImoBulanan untuk memutuskan apakah perlu kirim
//               ulang base64-nya ke backend untuk ditimpa ke Drive, atau
//               tidak perlu sama sekali kalau user pakai foto lama apa
//               adanya (sudah ada di Drive, tidak diubah).
// ---------------------------------------------------------------------
const SmartcardWidget = {
  state: { data: null, isNew: false },
  els: {},

  init() {
    this.els = {
      checking: document.getElementById("smartcardCheckingState"),
      uploadState: document.getElementById("smartcardUploadState"),
      existingState: document.getElementById("smartcardExistingState"),
      existingThumb: document.getElementById("smartcardExistingThumb"),
      dz: document.getElementById("dzSmartcard"),
      input: document.getElementById("fileSmartcard"),
      thumbWrap: document.getElementById("thumbSmartcard"),
      err: document.getElementById("err-smartcard"),
      btnLihat: document.getElementById("btnLihatSmartcard"),
      overlay: document.getElementById("smartcardOverlay"),
      previewImg: document.getElementById("smartcardPreviewImg"),
      btnKembali: document.getElementById("btnKembaliSmartcard"),
      btnPerbarui: document.getElementById("btnPerbaruiSmartcard"),
      inputUpdate: document.getElementById("fileSmartcardUpdate"),
    };
    this._wireDropzone();
    this._wirePopup();
  },

  showChecking() {
    this.els.checking.classList.remove("hidden");
    this.els.uploadState.classList.add("hidden");
    this.els.existingState.classList.add("hidden");
  },

  showUploadNeeded() {
    this.els.checking.classList.add("hidden");
    this.els.uploadState.classList.remove("hidden");
    this.els.existingState.classList.add("hidden");
  },

  showExisting(data) {
    this.state.data = data;
    this.els.checking.classList.add("hidden");
    this.els.uploadState.classList.add("hidden");
    this.els.existingState.classList.remove("hidden");
    this.els.existingThumb.src = data.dataUrl;
    this._clearError();
  },

  /** Dipanggil sekali saat halaman dimuat (setelah login) — cek ke backend
   *  apakah pegawai ini sudah punya SmartCard tersimpan di Drive. */
  async checkExisting(user) {
    this.showChecking();
    try {
      const result = await Api.cekSmartcard(user);
      if (result && result.found) {
        this.state.isNew = false; // berasal dari Drive, BUKAN pilihan baru
        this.showExisting({
          dataUrl: `data:${result.mimeType};base64,${result.base64}`,
          mimeType: result.mimeType,
          fileName: result.fileName,
        });
        return;
      }
    } catch (err) {
      Toast.show("Gagal memeriksa SmartCard tersimpan: " + err.message, "warn");
    }
    this.showUploadNeeded();
  },

  _wireDropzone() {
    const { dz, input, thumbWrap } = this.els;
    if (!dz || !input) return;

    const openPicker = () => input.click();
    dz.addEventListener("click", openPicker);
    dz.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); }
    });

    input.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (file) this._applyNewFile(file, thumbWrap, dz);
      input.value = "";
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add("is-dragover"); });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove("is-dragover"); });
    });
    dz.addEventListener("drop", (e) => {
      const file = e.dataTransfer.files[0];
      if (file) this._applyNewFile(file, thumbWrap, dz);
    });
  },

  _wirePopup() {
    const { btnLihat, overlay, previewImg, btnKembali, btnPerbarui, inputUpdate } = this.els;
    if (!btnLihat || !overlay) return;

    const open = () => {
      if (!this.state.data) return;
      previewImg.src = this.state.data.dataUrl;
      overlay.classList.add("is-open");
      overlay.setAttribute("aria-hidden", "false");
    };
    const close = () => {
      overlay.classList.remove("is-open");
      overlay.setAttribute("aria-hidden", "true");
    };

    btnLihat.addEventListener("click", open);
    btnKembali.addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

    // "Perbarui SmartCard" -> buka file picker tersembunyi. Foto yang
    // dipilih LANGSUNG menggantikan tampilan widget (state "sudah
    // tersimpan" dengan foto baru) + popup ditutup. Foto ini baru benar-
    // benar dikirim & ditimpa ke Drive nanti saat klik "Unduh IMO"
    // (lihat Api.simpanImoBulanan / getUploadPayload di bawah).
    btnPerbarui.addEventListener("click", () => inputUpdate.click());
    inputUpdate.addEventListener("change", async (e) => {
      const file = e.target.files[0];
      inputUpdate.value = "";
      if (!file) return;
      const ok = await this._applyNewFile(file, null, null);
      if (ok) {
        close();
        Toast.show('SmartCard diperbarui. Perubahan tersimpan ke Drive saat klik "Unduh IMO".', "info");
      }
    });
  },

  /** Validasi + terapkan foto baru (dari dropzone ATAU popup "Perbarui
   *  SmartCard") sebagai state aktif, lalu tampilkan widget dalam kondisi
   *  "sudah tersimpan" (foto baru ini). Return true kalau berhasil. */
  async _applyNewFile(file, thumbWrap, dz) {
    if (!file.type.startsWith("image/")) { Toast.show("File yang dipilih bukan gambar.", "error"); return false; }
    if (file.size > 8 * 1024 * 1024) { Toast.show("Ukuran foto maksimal 8MB.", "error"); return false; }

    const dataUrl = await this._readAsDataURL(file);
    this.state.isNew = true; // wajib dikirim & ditimpa ke Drive saat "Unduh IMO"

    if (dz) dz.classList.remove("is-invalid");
    if (thumbWrap) thumbWrap.innerHTML = "";

    this.showExisting({ dataUrl, mimeType: file.type, fileName: file.name });
    return true;
  },

  _clearError() {
    const field = this.els.err && this.els.err.closest(".field");
    if (field) field.classList.remove("has-error");
    if (this.els.dz) this.els.dz.classList.remove("is-invalid");
  },

  _readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  },

  /** Payload tambahan untuk action "simpanImoBulanan" — base64 HANYA
   *  disertakan kalau foto SmartCard aktif ini baru/berubah (isNew).
   *  Kalau user memakai foto lama dari Drive apa adanya, return null
   *  (tidak perlu kirim ulang & tidak perlu ditimpa di backend). */
  getUploadPayload() {
    if (!this.state.data || !this.state.isNew) return null;
    const base64 = this.state.data.dataUrl.split(",")[1];
    return { smartcardBase64: base64, smartcardMimeType: this.state.data.mimeType };
  },

  /** Dipanggil setelah "Unduh IMO" berhasil menyimpan — foto aktif saat
   *  ini sudah tercatat di Drive, jadi tidak "baru" lagi kalau user
   *  langsung mengulang proses tanpa mengubah apa pun. */
  markSaved() {
    this.state.isNew = false;
  },
};

// ---------------------------------------------------------------------
// Dropdown Bulan & Tahun
// ---------------------------------------------------------------------
const MonthYear = {
  init(onChange) {
    const selBulan = document.getElementById("selBulan");
    const selTahun = document.getElementById("selTahun");
    const now = new Date();

    BULAN_LIST.forEach((nama, idx) => {
      const o = document.createElement("option");
      o.value = String(idx + 1).padStart(2, "0");
      o.textContent = nama;
      selBulan.appendChild(o);
    });
    selBulan.value = String(now.getMonth() + 1).padStart(2, "0");

    const currentYear = now.getFullYear();
    for (let y = currentYear - 2; y <= currentYear + 1; y++) {
      const o = document.createElement("option");
      o.value = String(y);
      o.textContent = String(y);
      selTahun.appendChild(o);
    }
    selTahun.value = String(currentYear);

    selBulan.addEventListener("change", onChange);
    selTahun.addEventListener("change", onChange);
  },

  get() {
    const bulanIdx = Number(document.getElementById("selBulan").value); // 1-12
    const tahun = document.getElementById("selTahun").value;
    return { bulanIdx, bulanNama: BULAN_LIST[bulanIdx - 1], tahun };
  },
};

// ---------------------------------------------------------------------
// BARU — Mode "Stasiun Kedudukan" / "Stasiun Tempat Wakilan" (mirip
// Form.setMode di form.js milik menu Per Hari, versi ringkas khusus
// Per Bulan). Mode "Stasiun Tempat Wakilan" HANYA menambah 1 dropdown
// combobox (Stasiun Tempat Wakilan) di Cover IMO — dropdown ini BUKAN
// input data baru, murni FILTER untuk memilih PDF harian Wakilan (dari
// menu Per Hari) mana yang mau digabungkan jadi rekap bulanan.
// ---------------------------------------------------------------------
const BulananMode = {
  mode: "kedudukan", // 'kedudukan' | 'wakilan'
  stasiunWakilan: "", // nama stasiun terpilih, hanya relevan saat mode wakilan

  _daftarStasiunCache: [],
  _daftarStasiunLoaded: false,
  _daftarStasiunPromise: null,

  els: {},

  init(onModeChange) {
    this._onModeChange = onModeChange;
    this.els = {
      fieldRow: document.getElementById("fieldRowStasiunWakilanBulanan"),
      input: document.getElementById("stasiunWakilanBulanan"),
      suggestBox: document.getElementById("stasiunWakilanBulananSuggest"),
      coverHint: document.getElementById("coverHint"),
    };
    this._wireAutocomplete();
  },

  /** Dipanggil oleh script mode-switcher di per-bulan.html saat tab diklik
   *  (atau sekali otomatis saat halaman pertama dimuat — BISA terjadi
   *  SEBELUM init() dipanggil dari DOMContentLoaded, karena script mode-
   *  switcher berjalan lebih dulu. Makanya di sini sengaja pakai
   *  document.getElementById() langsung, bukan this.els yang mungkin
   *  belum terisi, supaya tetap aman dipanggil kapan pun). */
  setMode(mode) {
    this.mode = mode === "wakilan" ? "wakilan" : "kedudukan";
    const isWakilan = this.mode === "wakilan";

    const fieldRow = document.getElementById("fieldRowStasiunWakilanBulanan");
    if (fieldRow) fieldRow.classList.toggle("hidden", !isWakilan);

    const coverHint = document.getElementById("coverHint");
    if (coverHint) {
      coverHint.textContent = isWakilan
        ? "Pilih Stasiun Tempat Wakilan, lalu bulan & tahun — dipakai sebagai filter daftar PDF tersimpan (asal dari mode Stasiun Tempat Wakilan di Per Hari) di bawah."
        : "Pilih bulan & tahun rekap — dipakai untuk mengisi cover, dan sekaligus jadi filter daftar PDF tersimpan di bawah.";
    }

    if (isWakilan) {
      this._prefetchDaftarStasiun();
    } else {
      // Balik ke Kedudukan: kosongkan pilihan stasiun supaya tidak
      // "nyangkut" kalau user balik lagi ke mode Wakilan nanti.
      this.stasiunWakilan = "";
      const input = document.getElementById("stasiunWakilanBulanan");
      if (input) input.value = "";
    }

    if (typeof this._onModeChange === "function") this._onModeChange();
  },

  _prefetchDaftarStasiun() {
    if (this._daftarStasiunLoaded || this._daftarStasiunPromise) return this._daftarStasiunPromise;
    this._daftarStasiunPromise = Api.getDaftarStasiun()
      .then((data) => {
        this._daftarStasiunCache = Array.isArray(data) ? data : [];
        this._daftarStasiunLoaded = true;
        return this._daftarStasiunCache;
      })
      .catch((err) => {
        console.warn("Gagal memuat daftar stasiun:", err.message);
        this._daftarStasiunPromise = null; // izinkan coba lagi nanti
        return [];
      });
    return this._daftarStasiunPromise;
  },

  _cariSaran(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [];
    return this._daftarStasiunCache
      .filter((s) => (s.nama || "").toLowerCase().includes(q) || (s.kode || "").toLowerCase().includes(q))
      .slice(0, 8);
  },

  _wireAutocomplete() {
    const { input, suggestBox } = this.els;
    if (!input || !suggestBox) return;

    const renderSuggest = () => {
      const matches = this._cariSaran(input.value);
      if (!matches.length) {
        suggestBox.classList.add("hidden");
        suggestBox.innerHTML = "";
        return;
      }
      suggestBox.innerHTML = matches.map((s) => {
        const nama = String(s.nama || "").replace(/"/g, "&quot;");
        const kode = String(s.kode || "").replace(/"/g, "&quot;");
        return `<button type="button" data-nama="${nama}" style="width:100%; text-align:left; padding:8px 14px; font-size:13.5px; background:transparent; border:none; border-bottom:1px solid var(--border); cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:8px;">
          <span>${nama}</span>${kode ? `<span style="font-size:11px; color:var(--ink-300); font-family:var(--font-mono);">${kode}</span>` : ""}
        </button>`;
      }).join("");
      suggestBox.classList.remove("hidden");
    };

    input.addEventListener("input", () => {
      // Selama diketik ulang, pilihan aktif dianggap belum valid lagi
      // sampai user memilih ulang dari daftar saran.
      this.stasiunWakilan = "";
      renderSuggest();
      if (typeof this._onModeChange === "function") this._onModeChange();
    });
    input.addEventListener("focus", renderSuggest);

    // 'mousedown' (bukan 'click') supaya kejadian sebelum 'blur' pada input.
    suggestBox.addEventListener("mousedown", (e) => {
      const btn = e.target.closest("button[data-nama]");
      if (!btn) return;
      e.preventDefault();
      const nama = btn.getAttribute("data-nama");
      input.value = nama;
      this.stasiunWakilan = nama;
      suggestBox.classList.add("hidden");
      suggestBox.innerHTML = "";
      if (typeof this._onModeChange === "function") this._onModeChange();
    });

    input.addEventListener("blur", () => {
      setTimeout(() => suggestBox.classList.add("hidden"), 150);
    });
  },
};

// ---------------------------------------------------------------------
// Komunikasi ke backend Google Apps Script
// ---------------------------------------------------------------------
const Api = {
  async _post(payload) {
    const res = await fetch(CONFIG.APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Server merespons status ${res.status}`);
    const json = await res.json();
    if (json.ok === false) throw new Error(json.message || "Terjadi kesalahan pada server.");
    try {
      if (json && json.counter && window.parent && window.parent !== window &&
          typeof window.parent.updateUsageCounter === "function") {
        window.parent.updateUsageCounter(json.counter);
      }
    } catch (e) { /* di luar dashboard — abaikan */ }
    return json;
  },

  /** Sama seperti dipakai widget "PDF Tersimpan" di sidebar dashboard. */
  async cekPdfTersimpan(nipp) {
    const json = await this._post({ action: "cekPdfTersimpan", nipp });
    return (json.data && json.data.list) || [];
  },

  /**
   * Cek apakah pegawai aktif sudah punya foto SmartCard tersimpan di
   * Drive (folder {DRIVE_ROOT_FOLDER}/{Stasiun}/{Jabatan}/{NIPP}/SmartCard/).
   * @param {object} user { nipp, jabatan, stasiun }
   * @returns {Promise<{found: boolean, base64?: string, mimeType?: string, fileName?: string}>}
   */
  async cekSmartcard(user) {
    const json = await this._post({
      action: "cekSmartcard",
      payload: {
        nipp: user.nipp,
        jabatan: user.jabatan,
        stasiun: user.stasiun,
        driveRootFolder: CONFIG.DRIVE_ROOT_FOLDER,
      },
    });
    return json.data || { found: false };
  },

  /**
   * Kirim PDF gabungan (Cover + SmartCard + Daftar Hadir + PDF harian) ke
   * backend untuk disimpan ke Drive — folder SAMA persis dengan menu Per
   * Hari ({DRIVE_ROOT_FOLDER}/{Stasiun}/{Jabatan}/{NIPP}/).
   *
   * PERLU DITAMBAHKAN di Code.gs: action "simpanImoBulanan" (lihat
   * catatan di kepala file ini).
   *
   * @param {object|null} smartcardPayload hasil SmartcardWidget.getUploadPayload()
   *   — { smartcardBase64, smartcardMimeType } kalau SmartCard baru/berubah,
   *   atau null kalau user memakai SmartCard lama dari Drive apa adanya
   *   (tidak perlu kirim ulang/ditimpa).
   */
  async simpanImoBulanan({ user, bulanNama, tahun, pdfFileName, pdfBase64, smartcardPayload, stasiunTempatWakilan }) {
    const json = await this._post({
      action: "simpanImoBulanan",
      payload: {
        nipp: user.nipp,
        nama: user.nama,
        jabatan: user.jabatan,
        stasiun: user.stasiun,
        bulan: bulanNama,
        tahun: tahun,
        driveRootFolder: CONFIG.DRIVE_ROOT_FOLDER,
        pdfFileName,
        pdfBase64,
        // BARU — hanya terisi saat mode "Stasiun Tempat Wakilan" (lihat
        // BulananMode). Kosong/tidak dikirim untuk mode Kedudukan, sama
        // sekali tidak mengubah perilaku lama.
        ...(stasiunTempatWakilan ? { stasiunTempatWakilan } : {}),
        ...(smartcardPayload || {}),
      },
    });
    return json.data || {};
  },

  /**
   * Ambil isi (base64) satu file PDF harian yang tersimpan di Drive, LEWAT
   * BACKEND (bukan fetch langsung ke drive.google.com dari browser).
   *
   * Kenapa tidak fetch(item.fileUrl) langsung? Karena item.fileUrl adalah
   * URL viewer Drive ("/file/d/{ID}/view"), bukan file mentah, DAN
   * drive.google.com tidak mengirim header CORS yang mengizinkan situs ini
   * membaca responsnya — browser akan memblokir fetch tsb (gagal total,
   * bukan cuma lambat). Solusinya: Apps Script (server) yang punya akses
   * langsung ke Drive (tanpa batasan CORS) yang mengambil bytes file lalu
   * mengirimkannya sebagai base64 ke frontend lewat action
   * "ambilPdfBase64" (lihat Code.gs).
   *
   * @param {string} fileId ID file Drive (diparse dari fileUrl)
   * @returns {Promise<string>} base64 isi PDF
   */
  async ambilPdfBase64(fileId) {
    const json = await this._post({ action: "ambilPdfBase64", fileId });
    if (!json.data || !json.data.base64) {
      throw new Error("Backend tidak mengembalikan isi file.");
    }
    return json.data.base64;
  },

  /**
   * Hapus 1 data PDF tersimpan — dipakai widget "PDF Tersimpan" saat user
   * salah upload dan ingin membetulkan sendiri. Backend menghapus BAIK
   * baris di sheet SerahTerima MAUPUN file PDF-nya di Google Drive
   * (dipindah ke Trash, lihat catatan di Code.gs -> hapusPdfTersimpan).
   * @param {object} user { nipp }
   * @param {string} fileUrl fileUrl item yang mau dihapus (dipakai backend
   *   untuk mencari baris yang tepat, dikombinasikan dengan NIPP).
   */
  async hapusPdfTersimpan(user, fileUrl) {
    const json = await this._post({
      action: "hapusPdfTersimpan",
      payload: { nipp: user.nipp, fileUrl },
    });
    return json.data || {};
  },

  /**
   * Ganti isi 1 PDF harian LAMA dengan hasil kompres ulang. Sengaja
   * dipertahankan meski fitur "Kompres PDF Lama" sudah dihapus dari UI —
   * bisa dipicu manual (mis. lewat console/skrip terpisah) untuk migrasi
   * PDF harian lama tanpa perlu ubah Code.gs lagi.
   * @returns {Promise<{fileUrl: string}>} fileUrl BARU (menggantikan yang lama)
   */
  async gantiPdfLamaTerkompresi({ nipp, fileUrl, pdfBase64 }) {
    const json = await this._post({
      action: "gantiPdfLamaTerkompresi",
      payload: { nipp, fileUrl, pdfBase64 },
    });
    return json.data || {};
  },

  /**
   * Ambil daftar Kode/Nama/Kelas seluruh Stasiun dari sheet MasterStasiun.
   * Dipakai buat cari Kelas Stasiun milik user saat membangun Cover PDF
   * rekap bulanan (lihat PdfBulanan._drawCoverPage di bawah).
   * @returns {Promise<Array<{kode:string, nama:string, kelas:string}>>}
   */
  async getDaftarStasiun() {
    const json = await this._post({ action: "getDaftarStasiun" });
    return json.data || [];
  },
};

/**
 * Ekstrak ID file Drive dari URL viewer standar yang dihasilkan
 * file.getUrl() di Apps Script, contoh:
 *   https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=drivesdk
 * Juga menangani variasi lain seperti "...?id=" atau "/open?id=...".
 */
function extractDriveFileId_(url) {
  const str = String(url || "");
  let m = str.match(/\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  m = str.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  return null;
}

// ---------------------------------------------------------------------
// Daftar "PDF Tersimpan" — diambil sekali per load, difilter ulang tiap
// kali dropdown Bulan/Tahun berubah (tidak perlu fetch ulang ke server).
// ---------------------------------------------------------------------
const SavedPdfList = {
  all: [],

  /** State popup konfirmasi hapus — item yang lagi menunggu konfirmasi
   *  user, plus referensi tombol 🗑 di kartunya (biar bisa dikembalikan
   *  ke kondisi normal kalau user batal/ada error). Diisi saat kartu
   *  tombol hapus diklik, dikosongkan lagi setelah popup ditutup. */
  _pendingDelete: null,

  /** Wire popup konfirmasi hapus (dipanggil SEKALI saat halaman dimuat —
   *  beda dengan _wireDeleteButtons() yang dipanggil ulang tiap render()
   *  karena tombol 🗑 di tiap kartu memang dibuat ulang, sementara popup
   *  sendiri elemennya tetap/statis di HTML). */
  initModal() {
    this.els = {
      overlay: document.getElementById("hapusPdfOverlay"),
      tanggal: document.getElementById("hapusPdfTanggal"),
      dinas: document.getElementById("hapusPdfDinas"),
      jenis: document.getElementById("hapusPdfJenis"),
      btnBatal: document.getElementById("btnBatalHapusPdf"),
      btnKonfirmasi: document.getElementById("btnKonfirmasiHapusPdf"),
    };
    const { overlay, btnBatal, btnKonfirmasi } = this.els;
    if (!overlay || !btnBatal || !btnKonfirmasi) return;

    btnBatal.addEventListener("click", () => this._closeModal());
    // Klik di area gelap luar kartu = sama seperti Batal (kecuali lagi
    // proses menghapus, supaya tidak ke-cancel di tengah request).
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay && !btnKonfirmasi.disabled) this._closeModal();
    });
    btnKonfirmasi.addEventListener("click", () => this._confirmDelete());
  },

  _openModal(item, btn) {
    this._pendingDelete = { item, btn };
    this.els.tanggal.textContent = item.tanggal;
    this.els.dinas.textContent = item.dinas;
    this.els.jenis.textContent = item.jenisSerahTerima;
    this.els.overlay.classList.add("is-open");
    this.els.overlay.setAttribute("aria-hidden", "false");
  },

  _closeModal() {
    this.els.overlay.classList.remove("is-open");
    this.els.overlay.setAttribute("aria-hidden", "true");
    this._pendingDelete = null;
    this._setConfirmLoading(false);
  },

  _setConfirmLoading(isLoading) {
    const { btnKonfirmasi, btnBatal } = this.els;
    btnKonfirmasi.disabled = isLoading;
    btnBatal.disabled = isLoading;
    btnKonfirmasi.querySelector(".btn--danger__label").classList.toggle("hidden", isLoading);
    btnKonfirmasi.querySelector(".btn--danger__spinner").classList.toggle("hidden", !isLoading);
  },

  async _confirmDelete() {
    if (!this._pendingDelete) return;
    const { item, btn } = this._pendingDelete;
    this._setConfirmLoading(true);
    try {
      await Api.hapusPdfTersimpan(Session.current, item.fileUrl);
      this.all = this.all.filter((it) => it.fileUrl !== item.fileUrl);
      const { bulanIdx, tahun } = MonthYear.get();
      this._closeModal();
      this.render(bulanIdx, tahun);
      Toast.show("Data berhasil dihapus.", "success");
    } catch (err) {
      this._setConfirmLoading(false);
      this._closeModal();
      if (btn) {
        btn.disabled = false;
        btn.classList.remove("opacity-50");
      }
      Toast.show("Gagal menghapus data: " + err.message, "error");
    }
  },

  async loadForUser(nipp) {
    document.getElementById("bulanPdfListWrap").innerHTML =
      `<div class="text-center py-6 text-xs text-slate-400">Memuat…</div>`;
    try {
      this.all = await Api.cekPdfTersimpan(nipp);
    } catch (err) {
      this.all = [];
      document.getElementById("bulanPdfListWrap").innerHTML =
        `<div class="text-center py-6 text-xs text-rose-400">Gagal memuat daftar PDF: ${err.message}</div>`;
      Toast.show("Gagal memuat daftar PDF tersimpan.", "error");
    }
  },

  _parseTanggal(str) {
    const parts = String(str || "").split("-").map(Number);
    const dd = parts[0] || 1, mm = parts[1] || 1, yyyy = parts[2] || 1970;
    return { dd, mm, yyyy, ts: new Date(yyyy, mm - 1, dd).getTime() };
  },

  /**
   * Filter sesuai bulan/tahun terpilih (+ mode aktif), lalu urutkan
   * tanggal muda dulu -> Pagi/Siang/Malam.
   *
   * BARU — mode-aware:
   *  - Mode "kedudukan": hanya entri yang stasiunTempatWakilan-nya KOSONG
   *    (perilaku lama, tidak berubah).
   *  - Mode "wakilan": HANYA entri yang stasiunTempatWakilan-nya SAMA
   *    dengan stasiun terpilih (BulananMode.stasiunWakilan). Kalau belum
   *    ada stasiun terpilih, langsung return [] (list kosong dulu) —
   *    sesuai kesepakatan, tidak menampilkan campuran/semua data.
   */
  filteredSorted(bulanIdx, tahun) {
    const isWakilan = BulananMode.mode === "wakilan";
    const stasiunTerpilih = String(BulananMode.stasiunWakilan || "").trim().toLowerCase();
    if (isWakilan && !stasiunTerpilih) return [];

    const filtered = this.all.filter((item) => {
      const t = this._parseTanggal(item.tanggal);
      if (t.mm !== bulanIdx || String(t.yyyy) !== String(tahun)) return false;

      const itemStasiunWakilan = String(item.stasiunTempatWakilan || "").trim().toLowerCase();
      if (isWakilan) return itemStasiunWakilan === stasiunTerpilih;
      return !itemStasiunWakilan; // mode kedudukan: hanya entri yang kosong
    });
    return filtered.sort((a, b) => {
      const ta = this._parseTanggal(a.tanggal).ts;
      const tb = this._parseTanggal(b.tanggal).ts;
      if (ta !== tb) return ta - tb;
      const da = DINAS_ORDER.hasOwnProperty(a.dinas) ? DINAS_ORDER[a.dinas] : 99;
      const db = DINAS_ORDER.hasOwnProperty(b.dinas) ? DINAS_ORDER[b.dinas] : 99;
      return da - db;
    });
  },

  render(bulanIdx, tahun) {
    const list = this.filteredSorted(bulanIdx, tahun);
    const wrap = document.getElementById("bulanPdfListWrap");
    document.getElementById("bulanPdfCount").textContent = String(list.length);

    if (!list.length) {
      const isWakilan = BulananMode.mode === "wakilan";
      const belumPilihStasiun = isWakilan && !String(BulananMode.stasiunWakilan || "").trim();
      wrap.innerHTML = belumPilihStasiun
        ? `<div class="text-center py-6 text-xs text-slate-400">Pilih Stasiun Tempat Wakilan dahulu untuk melihat PDF tersimpan.</div>`
        : `<div class="text-center py-6 text-xs text-slate-400">Belum ada PDF tersimpan pada bulan &amp; tahun ini.</div>`;
      return list;
    }

    wrap.innerHTML = list.map((item) => {
      const isLibur = item.dinas === "LIBUR";
      const dinasBadgeClass = isLibur
        ? "bg-rose-100 text-rose-600"
        : "bg-indigo-100 text-indigo-700";
      return `
      <div class="flex items-center justify-between gap-2 bg-white rounded-2xl border border-slate-100 px-3 py-2.5 shadow-sm" data-file-url="${item.fileUrl ? this._escapeAttr(item.fileUrl) : ""}">
        <div class="min-w-0">
          <p class="text-[11px] font-bold text-slate-700 font-mono truncate">${item.tanggal}</p>
          <div class="flex items-center gap-1.5 mt-0.5">
            <span class="text-[9px] ${dinasBadgeClass} font-bold px-1.5 py-0.5 rounded-full shrink-0">${item.dinas}</span>
            <span class="text-[10px] text-slate-500 truncate">${item.jenisSerahTerima}</span>
          </div>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${item.fileUrl
            ? `<a href="${item.fileUrl}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-semibold text-white bg-[#5B58CA] hover:bg-[#4a47b5] px-3 py-1.5 rounded-full transition">Lihat PDF</a>
               <button type="button" class="btn-hapus-pdf w-7 h-7 flex items-center justify-center rounded-full bg-rose-50 text-rose-500 hover:bg-rose-100 transition" title="Hapus data ini (file di Drive &amp; baris di sheet)" aria-label="Hapus data ini">
                 <i class="fa-solid fa-trash-can text-[11px]"></i>
               </button>`
            : `<span class="text-[10px] text-slate-300">Tidak ada</span>`}
        </div>
      </div>
    `;
    }).join("");

    this._wireDeleteButtons();
    return list;
  },

  /** Escape karakter yang bisa merusak atribut HTML (fileUrl ditaruh di
   *  atribut data-file-url supaya handler klik tombol hapus tahu item mana
   *  yang dipilih, tanpa perlu nyimpan index array yang gampang basi kalau
   *  list-nya berubah). */
  _escapeAttr(str) {
    return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  },

  /** Wire tombol hapus (🗑) di tiap kartu — dipanggil ulang tiap kali
   *  render() (innerHTML diganti total, jadi listener lama otomatis ikut
   *  hilang bersama elemennya; tidak perlu unwire manual). */
  _wireDeleteButtons() {
    const wrap = document.getElementById("bulanPdfListWrap");
    wrap.querySelectorAll(".btn-hapus-pdf").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const card = e.currentTarget.closest("[data-file-url]");
        const fileUrl = card && card.getAttribute("data-file-url");
        if (!fileUrl) return;
        const item = this.all.find((it) => it.fileUrl === fileUrl);
        if (!item) return;

        // Tombolnya sendiri dibuat "menekan" secara visual (bukan langsung
        // di-disable) sementara popup konfirmasi custom terbuka — proses
        // hapus yang sebenarnya baru jalan setelah user menekan "Ya, Hapus"
        // di dalam popup (lihat _openModal/_confirmDelete).
        this._openModal(item, e.currentTarget);
      });
    });
  },
};

// ---------------------------------------------------------------------
// Membangun PDF akhir dengan pdf-lib:
//   Hal 1: Cover (sesuai desain — logo Danantara/KAI + foto kereta di kanan)
//   Hal 2: Foto SmartCard (landscape)
//   Hal 3: Foto Daftar Hadir
//   Hal 4-selesai: gabungan PDF harian (urutan sudah difilter+diurutkan)
// ---------------------------------------------------------------------
const PdfBulanan = {
  // BARU — parameter `stasiunWakilan`: hanya terisi (non-kosong) saat mode
  // "Stasiun Tempat Wakilan" aktif (lihat wireUnduhImo()). Kalau terisi,
  // dipakai MENGGANTIKAN user.stasiun untuk (a) field UNIT KERJA di Cover
  // dan (b) nama file PDF hasil unduhan — supaya keduanya mengikuti stasiun
  // tempat wakilan yang dipilih, bukan stasiun kedudukan asli user. Mode
  // Kedudukan (stasiunWakilan kosong/tidak dikirim) perilakunya TIDAK berubah.
  async build({ user, bulanNama, tahun, smartcard, daftarHadir, savedList, stasiunWakilan, onProgress }) {
    const report = typeof onProgress === "function" ? onProgress : () => {};

    const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const out = await PDFDocument.create();

    // Fontkit WAJIB didaftarkan sebelum embedFont() dipakai dengan file
    // font sendiri (.ttf). Tanpa ini pdf-lib cuma bisa memakai 14 font
    // standar PDF (Helvetica dkk). Dipakai Cover untuk Lato Black &
    // Roboto Bold — lihat _embedCoverFonts().
    if (window.fontkit && typeof out.registerFontkit === "function") {
      out.registerFontkit(window.fontkit);
    }

    const fontBold = await out.embedFont(StandardFonts.HelveticaBold);
    const fontRegular = await out.embedFont(StandardFonts.Helvetica);

    const A4_LANDSCAPE = [841.89, 595.28];

    // ---- Halaman 1: Cover ----
    const cover = out.addPage(A4_LANDSCAPE);
    await this._drawCoverPage(out, cover, { fontBold, bulanNama, tahun, user, stasiunWakilan });
    report(5);

    // ---- Halaman 2: Foto SmartCard (landscape) ----
    if (smartcard) {
      const page = out.addPage(A4_LANDSCAPE);
      await this._drawHeaderedPhotoPage(out, page, { fontBold, title: "SMARTCARD", photo: smartcard });
    }
    report(10);

    // ---- Halaman 3: Foto Daftar Hadir ----
    if (daftarHadir) {
      const page = out.addPage(A4_LANDSCAPE);
      const title = `DAFTAR HADIR BULAN ${String(bulanNama).toUpperCase()} ${tahun}`;
      await this._drawHeaderedPhotoPage(out, page, { fontBold, title, photo: daftarHadir });
    }
    report(15);

    // ---- Halaman 4-selesai: gabungan PDF harian tersimpan ----
    // Diambil LEWAT BACKEND (Api.ambilPdfBase64), bukan fetch langsung ke
    // drive.google.com — lihat komentar di Api.ambilPdfBase64 kenapa fetch
    // langsung selalu gagal (CORS + URL yang diambil bukan file mentah).
    //
    // PERBAIKAN: sebelumnya tiap PDF harian diambil SATU PER SATU secara
    // berurutan (await di dalam for-loop) — kalau sebulan ada puluhan
    // shift, itu puluhan kali round-trip network berurutan ke Apps
    // Script, yang bikin proses terasa berat/lambat. Sekarang permintaan
    // diambil PARALEL (dibatasi beberapa sekaligus lewat FETCH_CONCURRENCY
    // supaya tidak membanjiri Apps Script), tapi halaman tetap DIGABUNG
    // sesuai URUTAN savedList (bukan urutan selesainya fetch), jadi hasil
    // PDF-nya identik seperti sebelumnya — cuma jauh lebih cepat.
    const total = savedList.length;
    const fetched = new Array(total).fill(null);
    let fetchedCount = 0;
    const FETCH_CONCURRENCY = 4;
    const fetchQueue = [];
    for (let i = 0; i < total; i++) fetchQueue.push(i);

    const fetchWorker = async () => {
      while (fetchQueue.length) {
        const idx = fetchQueue.shift();
        const item = savedList[idx];
        if (item.fileUrl) {
          try {
            const fileId = extractDriveFileId_(item.fileUrl);
            if (!fileId) throw new Error("ID file tidak ditemukan pada URL tersimpan.");
            fetched[idx] = { base64: await Api.ambilPdfBase64(fileId) };
          } catch (err) {
            fetched[idx] = { error: err };
          }
        }
        fetchedCount++;
        // Tahap fetch: 15% - 65%.
        report(15 + Math.round((fetchedCount / Math.max(total, 1)) * 50));
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(FETCH_CONCURRENCY, total) }, () => fetchWorker())
    );

    // ---- Gabungkan halaman sesuai urutan savedList (65% - 85%) ----
    for (let i = 0; i < total; i++) {
      const item = savedList[i];
      if (!item.fileUrl) continue;
      const result = fetched[i];
      if (!result) continue;
      if (result.error) {
        Toast.show(`Gagal memuat PDF ${item.tanggal} (${item.dinas}), dilewati. (${result.error.message})`, "warn");
        continue;
      }
      try {
        const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
        const srcDoc = await PDFDocument.load(bytes);
        const copied = await out.copyPages(srcDoc, srcDoc.getPageIndices());
        copied.forEach((p) => out.addPage(p));
      } catch (err) {
        Toast.show(`Gagal memuat PDF ${item.tanggal} (${item.dinas}), dilewati. (${err.message})`, "warn");
      }
      report(65 + Math.round(((i + 1) / Math.max(total, 1)) * 20));
    }

    report(88);
    const bytes = await out.save();
    report(92);
    const base64 = await this._toBase64(bytes);
    // Format: (BULAN)_STA (STASIUN)_(NAMA)_(JABATAN)_(NIPP).pdf
    // Contoh mode Kedudukan: AGUSTUS_STA GLENMORE_BUDI SANTOSO_PPKA_69123.pdf
    // Contoh mode Wakilan  : SEPTEMBER_STA SUMBERWADUNG_BUDI SANTOSO_PPKA_69123.pdf
    // (STASIUN memakai stasiunWakilan kalau mode Wakilan aktif — lihat
    // buildNamaFileBulanan_).
    const fileName = buildNamaFileBulanan_(bulanNama, user, stasiunWakilan);
    return { bytes, base64, fileName };
  },

  /**
   * Menggambar Halaman 1 (Cover) — LANGSUNG PAKAI GAMBAR DESAIN cover
   * (assets/img/cover-background.jpg) sebagai background 1 halaman penuh.
   * Semua elemen statis (foto kereta, logo Danantara & KAI, pita putih di
   * bawah, label "NAMA/NIPP/JABATAN/UNIT KERJA/DAOP" beserta tanda titik
   * dua, dan nilai DAOP "9 JEMBER") SUDAH jadi bagian dari gambar ini —
   * tidak digambar ulang oleh kode.
   *
   * Yang di-generate ulang secara dinamis (ditimpa di atas background,
   * pakai putih murni yang sama dengan pita cover supaya menyatu) HANYA
   * bagian yang berubah per pegawai/bulan:
   *   - 2 baris judul, rata KANAN:
   *       "LAPORAN KEGIATAN PENGOPERASIAN"
   *       "BULAN {Bulan} {Tahun}"
   *     -> font Lato Black, ukuran 111 px (ruang desain)
   *   - 4 nilai identitas di kolom kanan (NAMA, NIPP, JABATAN, UNIT KERJA)
   *     -> font Roboto Bold, ukuran 67 px (ruang desain)
   *   - Baris DAOP TIDAK disentuh (nilainya sudah tercetak di gambar).
   *
   * Catatan soal SATUAN: seluruh koordinat & ukuran font di bawah dinyatakan
   * dalam PIXEL ruang desain, yaitu piksel file cover-background.jpg
   * (3508 x 2480 px = A4 landscape @300dpi) diukur dari KIRI-ATAS. Helper
   * X()/Y()/H()/S() yang mengonversinya ke titik (pt) PDF. Jadi angka "111"
   * dan "67" di bawah persis sama dengan ukuran font di file desain aslinya.
   * Kalau gambar background diganti dengan desain baru yang layout-nya beda,
   * angka-angka ini perlu diukur ulang.
   */
  async _drawCoverPage(pdfDoc, page, { fontBold, bulanNama, tahun, user, stasiunWakilan }) {
    const { rgb } = PDFLib;
    const { width: pw, height: ph } = page.getSize();

    const INK = rgb(0, 0, 0);
    // Pita bawah cover adalah putih MURNI (255,255,255) — dipakai untuk
    // menimpa area teks sebelum menulis nilai sebenarnya, supaya tidak ada
    // bekas kotak yang warnanya beda dari sekitarnya.
    const BAND_BG = rgb(1, 1, 1);

    // ---- Gambar background (1 halaman penuh) ----
    const bgBytes = await this._fetchArrayBuffer("assets/img/cover-background.jpg");
    const bgImg = await pdfDoc.embedJpg(bgBytes);
    page.drawImage(bgImg, { x: 0, y: 0, width: pw, height: ph });

    // Skala px (ukuran asli gambar) -> pt (ukuran halaman PDF).
    const scale = bgImg.width / pw; // ~4.1667 untuk aset 3508x2480 di halaman A4

    /** px (dari kiri-atas gambar) -> pt (dari kiri-bawah halaman PDF). */
    const X = (px) => px / scale;
    const Y = (pxFromTop) => ph - pxFromTop / scale;
    const H = (pxHeight) => pxHeight / scale;
    /** ukuran (font/jarak) dalam px ruang desain -> pt. */
    const S = (px) => px / scale;

    // ---- Font cover (Lato Black & Roboto Bold) ----
    // Kalau gagal dimuat, _embedCoverFonts() otomatis jatuh ke Helvetica-Bold
    // supaya cover tetap jadi (bentuk huruf beda, tapi tidak gagal total).
    const { titleFont, valueFont } = await this._embedCoverFonts(pdfDoc, fontBold);

    // ==================== JUDUL (2 baris, RATA KANAN) ====================
    const TITLE_SIZE_PX = 111;              // Lato Black 111 (sesuai desain)
    const TITLE_RIGHT_PX = 3431;            // tepi kanan tempat kedua baris dirapatkan
    const TITLE_LEFT_LIMIT_PX = 1180;       // batas kiri aman (tidak menabrak apa pun)
    const TITLE_BASELINES_PX = [1752, 1886]; // baseline baris 1 & baris 2

    // Timpa seluruh blok judul lama dengan putih, lalu tulis ulang KEDUA
    // baris dengan font yang sama — supaya baris statis & baris dinamis
    // dijamin konsisten bentuk/ukurannya.
    page.drawRectangle({
      x: X(TITLE_LEFT_LIMIT_PX),
      y: Y(1935),
      width: X(3470) - X(TITLE_LEFT_LIMIT_PX),
      height: H(1935 - 1625),
      color: BAND_BG,
    });

    const titleLines = [
      "LAPORAN KEGIATAN PENGOPERASIAN",
      `BULAN ${String(bulanNama).toUpperCase()} ${tahun}`,
    ];

    // Ukuran judul TIDAK di-auto-shrink kecuali benar-benar kepanjangan
    // (semua nama bulan Indonesia sudah pasti muat di ukuran 111).
    const titleMaxWidth = X(TITLE_RIGHT_PX) - X(TITLE_LEFT_LIMIT_PX);
    let titleSize = S(TITLE_SIZE_PX);
    const titleFloor = S(80);
    titleLines.forEach((line) => {
      while (titleSize > titleFloor && titleFont.widthOfTextAtSize(line, titleSize) > titleMaxWidth) {
        titleSize -= 0.5;
      }
    });

    titleLines.forEach((line, i) => {
      const w = titleFont.widthOfTextAtSize(line, titleSize);
      page.drawText(line, {
        x: X(TITLE_RIGHT_PX) - w, // rata kanan
        y: Y(TITLE_BASELINES_PX[i]),
        size: titleSize,
        font: titleFont,
        color: INK,
      });
    });

    // ==================== BARIS IDENTITAS ====================
    // Hanya kolom NILAI (setelah tanda titik dua) yang ditulis. Label &
    // ":" sudah ada di gambar dan TIDAK disentuh. Baris DAOP juga tidak
    // disentuh karena nilainya ("9 JEMBER") sudah tercetak di desain.
    const VALUE_SIZE_PX = 67;      // Roboto Bold 67 (sesuai desain)
    const VALUE_X_PX = 563;        // titik mulai teks nilai (persis setelah ":")
    const VALUE_RIGHT_PX = 2600;   // batas kanan aman untuk nilai

    // UNIT KERJA = "UPT Stasiun {Kelas} {Nama}" — Kelas diambil dari sheet
    // MasterStasiun (kolom Kelas: "Kelas 1"/"Kelas 2"/"Kelas 3"/"Besar A"/
    // "Besar B"/"Besar C", dst), dicocokkan PERSIS (case-sensitive) dengan
    // nama stasiun milik user (dari sheet Pegawai). Kalau stasiunnya tidak
    // ketemu di MasterStasiun ATAU kolom Kelas-nya kosong, LEMPAR ERROR
    // (bukan fallback diam-diam) supaya ketahuan datanya belum lengkap —
    // caller (build IMO bulanan) sudah punya try/catch yang menampilkan
    // pesan ini lewat Toast.
    // Mode "Stasiun Tempat Wakilan": UNIT KERJA di cover memakai stasiun
    // yang dipilih di dropdown Stasiun Tempat Wakilan (parameter
    // stasiunWakilan), BUKAN stasiun kedudukan asli user (user.stasiun).
    // Mode Kedudukan (stasiunWakilan kosong) perilakunya sama seperti
    // sebelumnya — tetap pakai user.stasiun.
    const stasiunNama = String(stasiunWakilan || "").trim() || String(user.stasiun || "").trim();
    const daftarStasiun = await Api.getDaftarStasiun();
    const stasiunInfo = daftarStasiun.find((s) => s.nama === stasiunNama);
    const kelas = stasiunInfo ? String(stasiunInfo.kelas || "").trim() : "";
    if (!stasiunInfo || !kelas) {
      throw new Error(
        `Data Kelas untuk stasiun "${stasiunNama}" belum lengkap di sheet MasterStasiun. ` +
        `Lengkapi dulu kolom Kelas untuk stasiun ini sebelum membuat rekap bulanan.`
      );
    }
    const stasiunValue = `UPT Stasiun ${kelas} ${stasiunInfo.nama}`;

    const rows = [
      { label: "NAMA", value: user.nama || "-", baseline: 2056 },
      { label: "NIPP", value: user.nipp || "-", baseline: 2136 },
      { label: "JABATAN", value: user.jabatan || "-", baseline: 2216 },
      { label: "UNIT KERJA", value: stasiunValue, baseline: 2297 },
      // DAOP sengaja TIDAK ada di sini — sudah tercetak di gambar desain.
    ];

    const valueMaxWidth = X(VALUE_RIGHT_PX) - X(VALUE_X_PX);
    const valueSizeDefault = S(VALUE_SIZE_PX);
    const valueSizeFloor = S(48);

    rows.forEach((row) => {
      // Jaga-jaga: timpa area nilai dengan putih dulu. Tingginya sengaja
      // lebih kecil dari jarak antar-baris (±80 px) supaya tidak pernah
      // memotong baris di atas/bawahnya.
      page.drawRectangle({
        x: X(VALUE_X_PX),
        y: Y(row.baseline + 14),
        width: X(VALUE_RIGHT_PX) - X(VALUE_X_PX),
        height: H(70),
        color: BAND_BG,
      });

      const value = String(row.value);

      // Nilai ditulis dalam SATU baris (tinggi pita & jarak antar-baris
      // tidak memungkinkan 2 baris). Kalau kepanjangan: dikecilkan dulu
      // sampai batas bawah, baru dipotong + "…" sebagai jalan terakhir.
      let valueSize = valueSizeDefault;
      while (valueSize > valueSizeFloor && valueFont.widthOfTextAtSize(value, valueSize) > valueMaxWidth) {
        valueSize -= 0.5;
      }
      const [line] = this._wrapTextToLines(valueFont, value, valueSize, valueMaxWidth, 1);

      page.drawText(line, {
        x: X(VALUE_X_PX),
        y: Y(row.baseline),
        size: valueSize,
        font: valueFont,
        color: INK,
      });
    });
  },

  /**
   * Memuat & menanamkan font cover (Lato Black untuk judul, Roboto Bold
   * untuk nilai identitas) dari assets/fonts/.
   *
   * Kedua file .ttf di repo sudah di-SUBSET (Lato: huruf kapital + angka
   * saja karena judul selalu uppercase; Roboto: Latin dasar + Latin-1)
   * sehingga ukurannya kecil (±7 KB & ±17 KB) — metrik hurufnya identik
   * dengan font aslinya, jadi posisi teks tetap persis seperti desain.
   *
   * `subset: true` membuat pdf-lib menanamkan HANYA glyph yang benar-benar
   * dipakai, jadi tambahan ukuran pada PDF hasil hampir tidak terasa.
   *
   * Kalau fontkit tidak tersedia atau file font gagal diambil, fungsi ini
   * JATUH KE Helvetica-Bold (font standar PDF) supaya pembuatan cover tidak
   * gagal total — bentuk hurufnya beda, tapi PDF tetap jadi. Kasus ini
   * diberi peringatan lewat Toast supaya ketahuan.
   */
  async _embedCoverFonts(pdfDoc, fallbackFont) {
    if (!window.fontkit || typeof pdfDoc.registerFontkit !== "function") {
      Toast.show("Font cover (Lato/Roboto) tidak dapat dimuat — cover memakai font cadangan.", "warn");
      return { titleFont: fallbackFont, valueFont: fallbackFont };
    }
    try {
      const [latoBytes, robotoBytes] = await Promise.all([
        this._fetchArrayBuffer("assets/fonts/Lato-Black.ttf"),
        this._fetchArrayBuffer("assets/fonts/Roboto-Bold.ttf"),
      ]);
      const titleFont = await pdfDoc.embedFont(latoBytes, { subset: true });
      const valueFont = await pdfDoc.embedFont(robotoBytes, { subset: true });
      return { titleFont, valueFont };
    } catch (err) {
      console.warn("Gagal memuat font cover:", err.message);
      Toast.show("Font cover (Lato/Roboto) gagal dimuat — cover memakai font cadangan.", "warn");
      return { titleFont: fallbackFont, valueFont: fallbackFont };
    }
  },

  /**
   * Membungkus teks jadi beberapa baris berdasarkan lebar maksimum, mirip
   * doc.splitTextToSize() di jsPDF (dipakai di pdf.js) tapi versi pdf-lib.
   * Baris terakhir yang masih kepanjangan akan dipotong + diberi "…".
   */
  _wrapTextToLines(font, text, size, maxWidth, maxLines) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let current = "";

    words.forEach((word) => {
      const candidate = current ? `${current} ${word}` : word;
      if (!current || font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    });
    if (current) lines.push(current);

    if (lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      let last = kept[maxLines - 1];
      while (last.length > 1 && font.widthOfTextAtSize(`${last}…`, size) > maxWidth) {
        last = last.slice(0, -1);
      }
      kept[maxLines - 1] = `${last}…`;
      return kept;
    }
    return lines;
  },

  /**
   * Halaman berisi 1 judul (header) di atas + 1 foto yang diperbesar
   * memenuhi SISA halaman (bukan cuma ukuran asli fotonya) — dipakai untuk
   * halaman SmartCard & Daftar Hadir.
   *
   * Foto SELALU diperbesar (ratio TIDAK dibatasi maksimum 1x) sampai
   * menyentuh salah satu sisi area yang tersedia, supaya foto kecil
   * sekalipun tetap terlihat penuh 1 halaman — hanya menyisakan sedikit
   * jarak di kanan/kiri/bawah, dan tidak menutupi header di atas.
   */
  async _drawHeaderedPhotoPage(pdfDoc, page, { fontBold, title, photo }) {
    const { rgb } = PDFLib;
    const { width: pw, height: ph } = page.getSize();
    const INK = rgb(0.07, 0.08, 0.11);
    const LINE = rgb(0.85, 0.85, 0.85);

    // ---- Header ----
    const headerSize = 22;
    const headerY = ph - 40; // baseline judul, 40pt dari atas halaman
    const headerW = fontBold.widthOfTextAtSize(title, headerSize);
    page.drawText(title, { x: (pw - headerW) / 2, y: headerY, size: headerSize, font: fontBold, color: INK });

    const dividerY = headerY - 16;
    page.drawLine({ start: { x: 40, y: dividerY }, end: { x: pw - 40, y: dividerY }, thickness: 1, color: LINE });

    // ---- Area foto: sisa halaman di bawah header, sedikit ruang di semua sisi ----
    const sideMargin = 20;
    const bottomMargin = 20;
    const topGap = 16; // jarak dari garis pembatas ke foto, supaya tidak menempel header
    const areaLeft = sideMargin;
    const areaRight = pw - sideMargin;
    const areaTop = dividerY - topGap;
    const areaBottom = bottomMargin;
    const maxW = areaRight - areaLeft;
    const maxH = areaTop - areaBottom;

    // Foto upload bisa berupa format apapun yang bisa dibuka browser (WEBP,
    // HEIC di Safari, dll) — sedangkan pdf-lib HANYA bisa embed JPEG/PNG
    // murni (embedJpg/embedPng melempar error kalau byte-nya bukan persis
    // format itu). Ini penyebab bug "gagal saat mulai memproses": begitu
    // sampai di halaman SmartCard/Daftar Hadir (persis di awal, sebelum
    // sempat menggabung PDF harian), foto non-JPEG/PNG bikin proses
    // langsung berhenti. Makanya foto SELALU digambar ulang lewat
    // <canvas> dulu (dikonversi ke PNG/JPEG bersih) sebelum di-embed. Kalau
    // normalisasi ini sendiri gagal, baru fallback ke bytes asli apa
    // adanya (perilaku lama).
    let embedBytes;
    let embedIsPng;
    try {
      const normalized = await this._normalizeImageForEmbed(photo.dataUrl, photo.mimeType, maxW, maxH);
      embedBytes = normalized.bytes;
      embedIsPng = normalized.isPng;
    } catch (err) {
      embedIsPng = !!(photo.mimeType && photo.mimeType.includes("png"));
      embedBytes = await (await fetch(photo.dataUrl)).arrayBuffer();
    }
    const img = embedIsPng ? await pdfDoc.embedPng(embedBytes) : await pdfDoc.embedJpg(embedBytes);

    // TANPA batas ", 1" — foto selalu diperbesar sampai memenuhi area,
    // berapa pun ukuran aslinya (sesuai permintaan: "buat full 1 halaman").
    const ratio = Math.min(maxW / img.width, maxH / img.height);
    const drawW = img.width * ratio;
    const drawH = img.height * ratio;
    page.drawImage(img, {
      x: areaLeft + (maxW - drawW) / 2,
      y: areaBottom + (maxH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  },

  /** Gambar ulang foto lewat <canvas> supaya hasil akhirnya SELALU berupa
   *  PNG/JPEG murni (byte-nya benar-benar valid, bukan cuma nama/ekstensi
   *  filenya), siap di-embed pdf-lib. Perlu karena foto upload bisa datang
   *  dari format lain (WEBP, HEIC, dst) yang tidak bisa langsung di-embed
   *  pdf-lib walau bisa ditampilkan browser. Latar diisi putih dulu supaya
   *  foto PNG transparan tidak berubah jadi hitam saat dikonversi ke JPEG.
   *
   *  SEKALIAN di-resize (downscale saja, TIDAK PERNAH upscale) ke resolusi
   *  yang sepadan dengan area foto di halaman (maxWpt x maxHpt, dalam pt)
   *  pada ~300 DPI cetak — sama seperti perbaikan di pdf.js. Foto
   *  SmartCard/Daftar Hadir sering diunggah dari hasil scan/kamera
   *  beresolusi sangat tinggi, padahal cuma digambar memenuhi 1 halaman
   *  A4; piksel di atas 300 DPI pada ukuran itu tidak pernah kelihatan,
   *  jadi memangkasnya tidak membuat foto pecah — hanya memperkecil file. */
  _normalizeImageForEmbed(dataUrl, mimeType, maxWpt, maxHpt) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const TARGET_DPI = 300;
          const natW = img.naturalWidth || img.width;
          const natH = img.naturalHeight || img.height;

          let outW = natW;
          let outH = natH;
          if (maxWpt && maxHpt) {
            const maxWpx = Math.max(1, Math.round((maxWpt / 72) * TARGET_DPI));
            const maxHpx = Math.max(1, Math.round((maxHpt / 72) * TARGET_DPI));
            const scale = Math.min(1, maxWpx / natW, maxHpx / natH); // jangan upscale
            outW = Math.max(1, Math.round(natW * scale));
            outH = Math.max(1, Math.round(natH * scale));
          }

          const canvas = document.createElement("canvas");
          canvas.width = outW;
          canvas.height = outH;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Canvas 2D context tidak tersedia.");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, outW, outH);

          const isPng = !!(mimeType && mimeType.includes("png"));
          const outType = isPng ? "image/png" : "image/jpeg";
          const outUrl = canvas.toDataURL(outType, 0.92);
          if (!outUrl || outUrl === "data:,") throw new Error("Gagal mengonversi foto.");

          fetch(outUrl)
            .then((res) => res.arrayBuffer())
            .then((bytes) => resolve({ bytes, isPng }))
            .catch(reject);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error("Gagal memuat foto untuk dikonversi."));
      img.src = dataUrl;
    });
  },

  async _fetchArrayBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Status ${res.status}`);
    return await res.arrayBuffer();
  },

  /**
   * Konversi bytes PDF akhir ke base64 (dipakai untuk dikirim ke Apps
   * Script lewat JSON, karena Web App Apps Script cuma menerima
   * teks/JSON, bukan file biner langsung).
   *
   * PERBAIKAN: sebelumnya dibangun lewat loop `binary += ...` yang
   * menumpuk satu string JS raksasa sepanjang seluruh isi file (bisa
   * ratusan MB untuk PDF gabungan sebulan) sebelum di-base64. Sekarang
   * memakai Blob + FileReader.readAsDataURL, yang encoding-nya ditangani
   * native oleh browser (jauh lebih hemat memori & tidak menumpuk string
   * lewat concatenation di JS).
   */
  _toBase64(bytes) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([bytes], { type: "application/pdf" });
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error("Gagal mengonversi PDF ke base64."));
      reader.readAsDataURL(blob);
    });
  },
};

// ---------------------------------------------------------------------
// Wiring "Unduh IMO"
// ---------------------------------------------------------------------
function validateBeforeDownload() {
  let ok = true;

  // SmartCard valid kalau state-nya terisi — baik dari upload baru MAUPUN
  // dari hasil "sudah ada di Drive" yang otomatis ke-load (lihat
  // SmartcardWidget.checkExisting). Error/highlight cuma relevan kalau
  // tampilannya sedang di state "wajib upload" (dzSmartcard).
  const hasSmartcard = !!SmartcardWidget.state.data;
  const hasDaftarHadir = !!UploadSingle.state.daftarHadir;

  const smartcardErrField = document.getElementById("err-smartcard").closest(".field");
  const dzSmartcard = document.getElementById("dzSmartcard");
  if (smartcardErrField) smartcardErrField.classList.toggle("has-error", !hasSmartcard);
  if (dzSmartcard) dzSmartcard.classList.toggle("is-invalid", !hasSmartcard);

  document.getElementById("err-daftarHadir").closest(".field").classList.toggle("has-error", !hasDaftarHadir);
  document.getElementById("dzDaftarHadir").classList.toggle("is-invalid", !hasDaftarHadir);

  if (!hasSmartcard || !hasDaftarHadir) ok = false;
  if (!ok) Toast.show("Lengkapi upload SmartCard & Daftar Hadir terlebih dahulu.", "error");
  return ok;
}

function wireUnduhImo() {
  document.getElementById("btnUnduhImo").addEventListener("click", async () => {
    if (!Session.current) { Toast.show("Silakan login terlebih dahulu.", "warn"); return; }
    if (!validateBeforeDownload()) return;

    const isWakilan = BulananMode.mode === "wakilan";
    const stasiunWakilan = String(BulananMode.stasiunWakilan || "").trim();
    if (isWakilan && !stasiunWakilan) {
      Toast.show("Pilih Stasiun Tempat Wakilan terlebih dahulu.", "error");
      return;
    }

    const { bulanIdx, bulanNama, tahun } = MonthYear.get();
    const savedList = SavedPdfList.filteredSorted(bulanIdx, tahun);

    if (!savedList.length) {
      Toast.show(`Belum ada PDF harian tersimpan untuk ${bulanNama} ${tahun}. Tetap melanjutkan dengan Cover + SmartCard + Daftar Hadir saja.`, "warn");
    }

    try {
      // Tahap 1 (0% - 92%): menyusun & menggabungkan seluruh halaman PDF.
      Busy.show("MEMBUAT PDF…", { progress: true });
      const pdf = await PdfBulanan.build({
        user: Session.current,
        bulanNama,
        tahun,
        // BARU — hanya dikirim (non-kosong) saat mode "Stasiun Tempat
        // Wakilan" aktif, supaya nama file & UNIT KERJA di Cover memakai
        // stasiun wakilan, bukan stasiun kedudukan user (lihat
        // PdfBulanan.build/_drawCoverPage/buildNamaFileBulanan_).
        stasiunWakilan: isWakilan ? stasiunWakilan : "",
        smartcard: SmartcardWidget.state.data,
        daftarHadir: UploadSingle.state.daftarHadir,
        savedList,
        onProgress: (pct) => Busy.setProgress(pct),
      });

      // Tahap 2 (92% - 97%): mengunggah/menyimpan PDF akhir ke Google Drive.
      // smartcardPayload cuma terisi (dan dikirim) kalau foto SmartCard-nya
      // baru/berubah — lihat SmartcardWidget.getUploadPayload().
      Busy.show("MENYIMPAN PDF…", { progress: true });
      Busy.setProgress(92);
      await Api.simpanImoBulanan({
        user: Session.current, bulanNama, tahun,
        pdfFileName: pdf.fileName, pdfBase64: pdf.base64,
        smartcardPayload: SmartcardWidget.getUploadPayload(),
        stasiunTempatWakilan: isWakilan ? stasiunWakilan : "",
      });
      SmartcardWidget.markSaved();
      Busy.setProgress(97);

      // Tahap 3 (97% - 100%): mengunduh PDF ke perangkat.
      Busy.show("MENDOWNLOAD PDF…", { progress: true });
      Busy.setProgress(97);
      downloadPdfBytes_(pdf.bytes, pdf.fileName);
      Busy.setProgress(100);

      Busy.hide();
      const folderPath = `${CONFIG.DRIVE_ROOT_FOLDER}/${Session.current.stasiun}/${Session.current.jabatan}/${Session.current.nipp}/${tahun}/${bulanNama}/` + (isWakilan ? `${stasiunWakilan}/` : "");
      Toast.show(`Tersimpan sebagai "${pdf.fileName}" di ${folderPath} dan sudah diunduh.`, "success");
    } catch (err) {
      Busy.hide();
      Toast.show("Gagal membuat/menyimpan IMO bulanan: " + err.message, "error");
    }
  });
}

// ---------------------------------------------------------------------
// Ajakan login (kalau belum login lewat dashboard IMO Tools)
// ---------------------------------------------------------------------
function wireLoginGate() {
  const btn = document.getElementById("btnGoLogin");
  if (!btn) return;
  btn.addEventListener("click", () => {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.openLoginModal === "function") {
        window.parent.openLoginModal();
      } else {
        Toast.show("Buka menu utama IMO Tools untuk login.", "warn");
      }
    } catch (err) {
      Toast.show("Buka menu utama IMO Tools untuk login.", "warn");
    }
  });
}

// ---------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", () => {
  Toast.init();
  wireLoginGate();
  UploadSingle.init();
  SmartcardWidget.init();
  SavedPdfList.initModal();
  wireUnduhImo();

  const loggedIn = Session.load();

  const refreshList = () => {
    const { bulanIdx, tahun } = MonthYear.get();
    SavedPdfList.render(bulanIdx, tahun);
  };

  // BARU — BulananMode.init() dipanggil SEBELUM MonthYear.init() supaya
  // elemen-elemennya (fieldRowStasiunWakilanBulanan, dst) sudah ke-wire
  // saat refreshList pertama kali jalan. refreshList sendiri dipakai
  // sebagai callback onModeChange (ganti tab / ganti pilihan stasiun ->
  // render ulang list dari cache, tidak fetch ulang ke server).
  BulananMode.init(refreshList);

  MonthYear.init(refreshList);

  if (loggedIn) {
    SavedPdfList.loadForUser(Session.current.nipp).then(refreshList);
    SmartcardWidget.checkExisting(Session.current);
  } else {
    Toast.show("Silakan login terlebih dahulu untuk membuat rekap IMO bulanan.", "warn");
  }
});
