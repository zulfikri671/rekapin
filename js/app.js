/**
 * ============================================================
 * REKAPIN — Frontend (gas-ui-studio Jalur B REST + gas-scale-turbo2)
 * Setiap layar: loadX() → callApi() → renderX(data)  (renderX murni, bisa dipanggil ulang)
 * Lapisan data: SWR 30 dtk · dedupe · batch per tik · epoch tulis · prefetch · sessionStorage
 * ============================================================
 */
'use strict';
function debounce(fn, ms = 150) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ════════════════════════════════════════════════════════
// BAGIAN 0: TRANSPORT — Jalur B (fetch POST text/plain → GAS /exec)
// ════════════════════════════════════════════════════════
const APP_VERSI = '1.7.0';
const CFG = window.APP_CONFIG || {};
const DEMO = !CFG.GAS_API_URL || /GANTI|XXXX/.test(CFG.GAS_API_URL);
const USE_HASH = true;
/** Aksi baca: boleh diulang otomatis, digabung dalam batch, dan di-cache SWR. */
const BACA = new Set(['getAllConfig', 'getDashboardData', 'getKelasMapel', 'getSiswaKelas', 'getAbsensi', 'getKeaktifan', 'getNilai', 'getPengaturan', 'getRekap',
  'getJurnal', 'getDaftarJurnal', 'getJadwal', 'getRemedial', 'getRaporSiswa', 'getPemeliharaan', 'getDataContoh', 'previewModeKatrol', 'getRiwayatNilai',
  'getCapaian', 'getDeskripsiKelas', 'getBandingKelas']);
const jeda = ms => new Promise(ok => setTimeout(ok, ms));

class ApiError extends Error { constructor(code, message) { super(message || 'Terjadi kesalahan.'); this.code = code || 'SERVER'; } }
function apiError(message, code) { return new ApiError(code, message); }

/** Bilah progres tipis di atas layar untuk panggilan yang terlihat. */
const Muat = {
  n: 0,
  mulai() { this.n++; const b = document.getElementById('loadBar'); if (b) { b.classList.remove('done'); b.classList.add('on'); } },
  selesai() { this.n = Math.max(0, this.n - 1); if (this.n) return; const b = document.getElementById('loadBar'); if (b) { b.classList.add('done'); b.classList.remove('on'); } }
};

/** Sesi PIN: token di localStorage (berumur 30 hari, bisa dicabut); data di sessionStorage. */
const Sesi = {
  KUNCI: 'rekapin_token', BOOT: 'rekapin_boot',
  get token() { try { return localStorage.getItem(this.KUNCI) || ''; } catch (e) { return ''; } },
  simpanToken(t) { try { localStorage.setItem(this.KUNCI, t); } catch (e) { } },
  simpanBoot(b) { try { sessionStorage.setItem(this.BOOT, JSON.stringify(b)); } catch (e) { } },
  bootTersimpan() { try { return JSON.parse(sessionStorage.getItem(this.BOOT) || 'null'); } catch (e) { return null; } },
  hapus() { try { localStorage.removeItem(this.KUNCI); sessionStorage.removeItem(this.BOOT); } catch (e) { } Data.hapusSemua(); },
  berakhir(pesan) {
    if (!Sesi.token && !document.getElementById('loginScreen').hidden) return;
    Sesi.hapus(); tampilkanLogin(pesan || 'Sesi berakhir. Masukkan PIN lagi.');
  }
};

const API = {
  putus: false, lastMs: 0, versiServer: '',
  panggil(action, payload, o = {}) {
    if (!DEMO && !o.dariOutbox && Outbox.boleh(action)) {
      if (!navigator.onLine) return Promise.resolve(Outbox.tambah(action, payload));   // tanpa sinyal: simpan di HP dulu
      Outbox.buang(action, payload);                                                     // perubahan baru menggantikan antrean lama
    }
    const req = { action, token: Sesi.token, payload: Object.assign({}, payload || {}) };
    if (o.sesudah) req.payload._sesudah = o.sesudah;
    if (!o.diam) Muat.mulai();
    return this._kirim(req, o, 0).then(res => {
      if (!o.diam) Muat.selesai();
      if (res.tokenBaru) Sesi.simpanToken(res.tokenBaru);
      if (res.ms != null) this.lastMs = res.ms;
      if (res.v) this.versiServer = res.v;
      if (!res.ok) {
        const er = res.error || {};
        if (er.code === 'AUTH_REQUIRED' && action !== 'authLogin') Sesi.berakhir(er.message);
        throw new ApiError(er.code, er.message);
      }
      if (!BACA.has(action) && action !== 'batch' && action !== 'authLogin') Data.setelahTulis(o.sesudah, res.sesudah, TULIS_TETAP[action]);
      return o.lengkap ? res : res.data;
    }, err => {
      if (!o.diam) Muat.selesai();
      const e = err instanceof ApiError ? err : new ApiError('JARINGAN', (err && err.message) || 'Koneksi gagal.');
      if (e.code === 'JARINGAN' && !DEMO && !o.dariOutbox && Outbox.boleh(action)) return Outbox.tambah(action, payload);
      throw e;
    });
  },
  _kirim(req, o, coba) {
    if (DEMO) return demoKirim(req);
    const ctrl = window.AbortController ? new AbortController() : null;
    const batas = setTimeout(() => { if (ctrl) ctrl.abort(); }, o.batasMs || 45000);
    const bolehUlang = BACA.has(req.action) || req.action === 'batch';
    return fetch(CFG.GAS_API_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // simple request: tanpa preflight CORS
      body: JSON.stringify(req), redirect: 'follow', signal: ctrl ? ctrl.signal : undefined
    }).then(r => { clearTimeout(batas); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(t => { try { return JSON.parse(t); } catch (e) { throw new Error('Respons server bukan JSON. Periksa URL /exec dan akses "Siapa saja".'); } })
      .then(res => {
        this.putus = false; tandaiOnline(true);
        if (!res.ok && res.error && res.error.code === 'SERVER_BUSY' && coba < 2) return jeda(700 * (coba + 1)).then(() => this._kirim(req, o, coba + 1));
        return res;
      }, err => {
        clearTimeout(batas);
        if (bolehUlang && coba < 2) return jeda(600 * (coba + 1)).then(() => this._kirim(req, o, coba + 1));
        this.putus = true; tandaiOnline(navigator.onLine);
        throw new ApiError('JARINGAN', err && err.name === 'AbortError' ? 'Server tidak merespons (batas waktu). Coba lagi.' : 'Tidak dapat terhubung ke server. Periksa koneksi internet lalu coba lagi.');
      });
  },
  hangatkan(lingkup) {
    if (DEMO) return;
    try {
      const k = 'warm_' + lingkup, t = +sessionStorage.getItem(k) || 0;
      if (Date.now() - t < 240000) return;
      sessionStorage.setItem(k, Date.now());
      fetch(CFG.GAS_API_URL + '?w=' + lingkup, { mode: 'no-cors' }).catch(() => { });
    } catch (e) { }
  }
};

function hashData(d) { const s = JSON.stringify(d); let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; }
const Data = {
  c: {}, inflight: {}, epoch: 0, antre: null, SEGAR: 30000,
  kunci: (a, p) => a + '|' + JSON.stringify(p || {}),
  /** BACA: kembalikan cache seketika, segarkan di latar bila basi. Setelah TULIS: wajib ambil baru. */
  ambil(a, p, o = {}) {
    const k = this.kunci(a, p), e = this.c[k], segar = o.ttl == null ? this.SEGAR : o.ttl;
    if (e && !o.paksa && !e.tulis) {
      if (e.basi || Date.now() - e.t > segar) this._jaringan(a, p, k, true);
      return Promise.resolve(e.d);
    }
    return this._jaringan(a, p, k, false, o.diam);
  },
  _jaringan(a, p, k, latar, diam) {
    const ep = this.epoch;
    if (this.inflight[k]) return this.inflight[k];
    const pr = this._antre(a, p, latar || diam).then(d => {
      delete this.inflight[k];
      if (ep !== this.epoch && latar) return d;
      const lama = this.c[k], h = hashData(d);
      this.c[k] = { d, t: Date.now(), h };
      this.simpanSesi();
      if (latar && lama && lama.h !== h) segarkanDiam();
      return d;
    }, er => { delete this.inflight[k]; if (latar) return null; throw er; });
    this.inflight[k] = pr; return pr;
  },
  _antre(a, p, diam) {
    return new Promise((ok, gagal) => {
      if (!this.antre) { this.antre = []; setTimeout(() => this._kirimAntre(), 0); }
      this.antre.push({ a, p, ok, gagal, diam });
    });
  },
  _kirimAntre() {
    const q = this.antre; this.antre = null;
    while (q && q.length) {
      const paket = q.splice(0, 10);
      if (paket.length === 1) { const j = paket[0]; API.panggil(j.a, j.p, { diam: j.diam }).then(j.ok, j.gagal); continue; }
      API.panggil('batch', { calls: paket.map(j => ({ action: j.a, payload: j.p })) }, { diam: paket.every(j => j.diam) })
        .then(hasil => paket.forEach((j, i) => {
          const r = hasil[i] || {};
          if (r.tokenBaru) Sesi.simpanToken(r.tokenBaru);
          if (r.ok) j.ok(r.data);
          else { if (r.error && r.error.code === 'AUTH_REQUIRED') Sesi.berakhir(r.error.message); j.gagal(new ApiError((r.error || {}).code, (r.error || {}).message)); }
        }), er => paket.forEach(j => j.gagal(er)));
    }
  },
  /** TULIS: semua cache ditandai wajib ambil baru; hasil _sesudah langsung mengisi cache (0 panggilan tambahan). */
  setelahTulis(minta, hasil, tetap) {
    this.epoch++;
    Object.keys(this.c).forEach(k => { if (tetap && tetap.includes(k.split('|')[0])) return; this.c[k].basi = true; this.c[k].tulis = true; });
    (hasil || []).forEach((r, i) => { const q = minta && minta[i]; if (r && r.ok && q) this.c[this.kunci(q[0], q[1])] = { d: r.data, t: Date.now(), h: hashData(r.data) }; });
    this.simpanSesi();
  },
  isi(a, p, d) { this.c[this.kunci(a, p)] = { d, t: Date.now(), h: hashData(d) }; this.simpanSesi(); },
  hapusSemua() { this.c = {}; this.inflight = {}; this.epoch++; try { sessionStorage.removeItem('rekapin_swr'); } catch (e) { } },
  prefetch(daftar, segera) {
    const f = () => daftar.forEach(x => { const k = this.kunci(x[0], x[1]); if (!this.c[k] && !this.inflight[k]) this._jaringan(x[0], x[1] || {}, k, true); });
    if (segera) f(); else if (window.requestIdleCallback) requestIdleCallback(f, { timeout: 2500 }); else setTimeout(f, 900);
  },
  simpanSesi: debounce(() => { try { const o = {}; Object.keys(Data.c).sort((a, b) => Data.c[b].t - Data.c[a].t).slice(0, 30).forEach(k => { o[k] = Data.c[k]; }); sessionStorage.setItem('rekapin_swr', JSON.stringify(o)); } catch (e) { } }, 1200),
  pulihkanSesi() { try { const o = JSON.parse(sessionStorage.getItem('rekapin_swr') || '{}'); Object.keys(o).forEach(k => { o[k].basi = true; Data.c[k] = o[k]; }); } catch (e) { } }
};

/** Data yang pasti tidak berubah oleh aksi tulis tertentu (tidak perlu diambil ulang). Selain ini: wajib ambil baru. */
const TULIS_TETAP = (() => {
  const t = ['getKelasMapel', 'getSiswaKelas', 'getPengaturan', 'getAllConfig', 'getJadwal'], tc = t.concat(['getCapaian']);
  // v1.6.1: data yang tidak berubah karena CP/TP/kalimat deskripsi/penyedia AI
  const luarCP = t.concat(['getAbsensi', 'getKeaktifan', 'getJurnal', 'getDaftarJurnal', 'getRemedial', 'getRekap', 'getDashboardData', 'getRiwayatNilai', 'getBandingKelas', 'getPemeliharaan', 'getDataContoh', 'previewModeKatrol']);
  const luarAI = luarCP.concat(['getNilai', 'getDeskripsiKelas', 'getRaporSiswa']);
  return { saveAbsensi: tc, saveKeaktifan: tc, tambahKeaktifan: tc, hapusKeaktifan: tc, saveNilai: tc, saveJurnal: tc, deleteJurnal: tc, saveRemedial: tc, saveTugas: t, deleteTugas: t, savePenyesuaian: tc, saveModeKatrol: tc, kunciNilai: tc,
    saveAgenda: ['getKelasMapel', 'getSiswaKelas', 'getAbsensi', 'getKeaktifan', 'getNilai', 'getRekap', 'getAllConfig', 'getJadwal', 'getCapaian'],
    saveCP: luarCP, deleteCP: luarCP, saveTP: luarCP, simpanTPBanyak: luarCP, deleteTP: luarCP, saveDeskripsiTemplate: luarCP.concat(['getNilai']),
    'ai.simpan': luarAI, 'ai.kunci': luarAI, 'ai.hapus': luarAI };
})();
/** Satu pintu untuk semua layar: baca lewat cache SWR, tulis langsung (dengan _sesudah bila perlu). */
function callApi(fn, params, o) { return BACA.has(fn) ? Data.ambil(fn, params || {}, o || {}) : API.panggil(fn, params || {}, o || {}); }

/** Data halaman yang dimuat ulang diam-diam bila hasil revalidasi berubah (tanpa kedip, posisi gulir tetap). */
const segarkanDiam = debounce(() => {
  if (document.getElementById('loginScreen') && !document.getElementById('loginScreen').hidden) return;
  if (state.current === 'nilai' && state.nilai.dirty) return;
  if (state.current === 'keaktifan' && state.keaktifan.menyimpan) return;
  if (state.current === 'absensi' && (state.absensi.selected.size || state.absensi.menyimpan || state.absensi.menunggu)) return;
  if (document.querySelector('.modal.show')) return;
  const y = window.scrollY;
  const fn = SECTION_LOADERS[state.current]; if (fn) { fn(); requestAnimationFrame(() => window.scrollTo(0, y)); }
}, 120);

function tandaiOnline(on) {
  const b = document.getElementById('demoBar'); if (!b || DEMO) return;
  if (!on) { b.hidden = false; b.classList.add('offline-bar'); b.textContent = 'Tidak ada koneksi. Absensi, keaktifan, nilai, dan jurnal tetap bisa diisi: disimpan di HP lalu dikirim otomatis saat online.'; }
  else if (b.classList.contains('offline-bar')) { b.hidden = true; b.classList.remove('offline-bar'); }
}
window.addEventListener('online', () => tandaiOnline(true));
window.addEventListener('offline', () => tandaiOnline(false));
// ═══ AKHIR TRANSPORT ═══

// ════════════════════════════════════════════════════════
// DATA CONTOH (MOCK) — hanya dipakai saat pratinjau di luar GAS.
// Uji status layar dengan ?state=empty | error | forbidden di URL pratinjau.
// ════════════════════════════════════════════════════════
const MOCK_STATE = (() => { try { return new URLSearchParams(location.search).get('state'); } catch (e) { return null; } })();
const NAMA_8A = ['Ahmad Fauzan Pratama', 'Aisyah Putri Rahmadani', 'Bagas Saputra', 'Bintang Maharani', 'Citra Kusuma Dewi', 'Dimas Aditya Nugroho',
  'Eka Wulandari', 'Fajar Ramadhan', 'Gita Permata Sari', 'Hendra Wijaya', 'Indah Lestari', 'Joko Santoso'];
const mockDb = {
  kelas: [
    { id: 'k8a', nama: 'Kelas 8A', idMapel: 'm1', namaMapel: 'Matematika', jumlahSiswa: 12 },
    { id: 'k8b', nama: 'Kelas 8B', idMapel: 'm1', namaMapel: 'Matematika', jumlahSiswa: 35 },
    { id: 'k9a', nama: 'Kelas 9A', idMapel: 'm1', namaMapel: 'Matematika', jumlahSiswa: 36 }
  ],
  mapel: [{ id: 'm1', nama: 'Matematika', jumlahKelas: 3 }, { id: 'm2', nama: 'Informatika', jumlahKelas: 0 }],
  siswa: NAMA_8A.map((n, i) => ({ id: 's' + (i + 1), nisn: '00812345' + String(60 + i), nama: n })),
  absen: { s3: 'S', s6: 'I', s8: 'A', s10: 'S' },
  aktif: { s1: 'Benar', s2: 'Benar', s3: 'Salah', s5: 'Benar', s6: 'Salah', s8: 'Benar', s10: 'Benar' },
  nilai: [[88, 84, 90], [92, 86, 89], [78, 80, 82], [95, 91, 94], [85, 83, 87], [70, 62, 65], [80, 77, 79], [60, 58, 61], [90, 88, 92], [72, 70, 74], [84, 80, 83], [66, 64, 60]],
  setting: {
    global: { kkm: 75, batasBawah: 65, batasAtas: 95, poinBenar: 2, poinSalah: 1, bobot: { tugas: 20, uts: 30, uas: 30, keaktifan: 10, absensi: 10 }, rumusKatrol: '' },
    perKelas: [{ idKelas: 'k8a', namaKelas: 'Kelas 8A', pakaiGlobal: true, nilai: {} }, { idKelas: 'k8b', namaKelas: 'Kelas 8B', pakaiGlobal: false, nilai: { kkm: 70, batasBawah: 60 } }, { idKelas: 'k9a', namaKelas: 'Kelas 9A', pakaiGlobal: true, nilai: {} }],
    agenda: [
      { id: 'a1', judul: 'UTS Matematika Kelas 8A', keterangan: 'Ujian Tengah Semester', tanggal: isoHari(3) },
      { id: 'a2', judul: 'Batas input nilai tugas', keterangan: 'Seluruh kelas 7 & 8', tanggal: isoHari(11) },
      { id: 'a3', judul: 'Rapat evaluasi tengah semester', keterangan: 'Ruang guru', tanggal: isoHari(16) }
    ]
  }
};
function isoHari(plus) { const d = new Date(); d.setDate(d.getDate() + plus); return d.toISOString().slice(0, 10); }
function mockRekap() {
  const kkm = 75;
  return {
    kkm, totalPertemuan: 18, perubahanKeaktifan: 12,
    trenKeaktifan: { labels: ['02 Okt', '09 Okt', '16 Okt', '23 Okt', '30 Okt', '06 Nov'], values: [47, 59, 55, 77, 82, 92] },
    siswa: mockDb.siswa.map((s, i) => {
      const [tg, ut, ua] = mockDb.nilai[i];
      const benar = 18 - (i % 7), salah = 2 + (i % 5), A = i % 4 === 2 ? 2 : 0, S = i % 3 === 0 ? 1 : 0, I = i % 5 === 4 ? 1 : 0;
      const asli = Math.round(tg * .2 + ut * .3 + ua * .3 + 8 + (18 - A - S - I) / 18 * 10 * (i % 2 ? .9 : 1));
      const tuntas = asli >= kkm;
      const katrol = tuntas ? null : Math.round(65 + asli / kkm * (kkm - 1 - 65));
      return { id: s.id, nama: s.nama, H: 18 - A - S - I, S, I, A,
        absen: [].concat(S ? [{ tanggal: isoHari(-9), status: 'S' }] : [], I ? [{ tanggal: isoHari(-6), status: 'I' }] : [], A ? [{ tanggal: isoHari(-12), status: 'A' }, { tanggal: isoHari(-2), status: 'A' }] : []),
        benar, salah, totalPoin: benar * 2 + salah, skorKeaktifan: Math.min(100, Math.round((benar * 2 + salah) / 36 * 100)),
        nilaiAsli: asli, nilaiKatrol: katrol, nilaiAkhir: tuntas ? Math.min(asli, 95) : katrol, tuntas };
    })
  };
}
const MOCK = {
  authLogin: p => { if (String(p.pin) !== '246810') throw apiError('PIN salah. Mode demo memakai PIN 246810.', 'VALIDATION'); return { token: 'demo-token' }; },
  gantiPin: p => { if (String(p.pinLama) !== '246810') throw apiError('PIN lama salah.', 'VALIDATION'); return { token: 'demo-token' }; },
  keluarSemua: () => ({ keluar: true }),
  migrasiPindai: () => ({ sumber: { nama: 'Database UJI — REKAPIN' }, dryRun: true, peringatan: [], laporan: { Kelas: { sumber: 1, ditambah: 1, diperbarui: 0, dilewati: 0 }, Siswa: { sumber: 30, ditambah: 30, diperbarui: 0, dilewati: 0 } } }),
  migrasiJalankan: () => ({ sumber: { nama: 'Database UJI — REKAPIN' }, dryRun: false, peringatan: [], laporan: { Kelas: { sumber: 1, ditambah: 1, diperbarui: 0, dilewati: 0 }, Siswa: { sumber: 30, ditambah: 30, diperbarui: 0, dilewati: 0 } } }),
  getAllConfig: () => ({ appName: 'REKAPIN', schoolName: 'UPT SMP Negeri 4 Gresik', userName: 'Ibu Ratna Sari', role: 'Guru Matematika', sapaan: 'Bu Ratna', semester: 'Semester Genap 2025/2026', logoUrl: '', versi: APP_VERSI + '-demo' }),
  getDashboardData: () => ({
    stats: { jumlahSiswa: 142, jumlahKelas: 4, kehadiranHariIni: 94.5, rataNilaiAkhir: 81.4 },
    trenKehadiran: { labels: ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Hari ini'], values: [95, 92.5, 96, 91, 97, 94, 94.5] },
    ketuntasan: { tuntas: 102, katrol: 30, belum: 10 },
    agenda: mockDb.setting.agenda,
    perhatian: [
      { idSiswa: 's1', nama: 'Ahmad Rizky', kelas: 'Kelas 8A', alasan: '3× Alpa', jenis: 'alpa' },
      { idSiswa: 's2', nama: 'Dewi Putri', kelas: 'Kelas 8B', alasan: 'Nilai < KKM', jenis: 'kkm' },
      { idSiswa: 's3', nama: 'Bagas Saputra', kelas: 'Kelas 7A', alasan: '4× Alpa', jenis: 'alpa' }
    ]
  }),
  getKelasMapel: () => ({ kelas: mockDb.kelas, mapel: mockDb.mapel }),
  getSiswaKelas: () => mockDb.siswa,
  saveKelas: p => ({ id: p.id || 'k' + Date.now() }),
  deleteKelas: p => ({ id: p.id }),
  saveMapel: p => ({ id: p.id || 'm' + Date.now() }),
  deleteMapel: p => { if (p.id === 'm1') throw apiError('Matematika masih dipakai 3 kelas. Pindahkan kelasnya dulu.', 'CONFLICT'); return { id: p.id }; },
  saveSiswa: p => ({ id: p.id || 's' + Date.now() }),
  deleteSiswa: p => ({ id: p.id }),
  previewImpor: p => ({ token: 'tok1', jumlahValid: 2, jumlahGagal: 1, rows: [
    { baris: 2, nisn: '0081234567', nama: 'Dimas Saputra', kelas: 'Kelas 8A', valid: true, pesan: 'Siap diimpor' },
    { baris: 3, nisn: '0081234568', nama: 'Laras Ayu', kelas: 'Kelas 8A', valid: true, pesan: 'Siap diimpor' },
    { baris: 4, nisn: '00812', nama: 'Rina Kusuma', kelas: 'Kelas 8A', valid: false, pesan: 'NISN harus 10 angka' }] }),
  simpanImpor: () => ({ jumlahSiswa: 2, jumlahKelasBaru: 0 }),
  getAbsensi: () => ({ tersimpan: true, terkunci: mockDb.kunci, siswa: mockDb.siswa.map(s => ({ id: s.id, nama: s.nama, status: mockDb.absen[s.id] || 'H' })) }),
  saveAbsensi: p => { p.items.forEach(it => { if (it.status === 'H') delete mockDb.absen[it.idSiswa]; else mockDb.absen[it.idSiswa] = it.status; }); return { jumlah: p.items.length }; },
  getKeaktifan: () => ({ poinBenar: 2, poinSalah: 1, terkunci: mockDb.kunci, siswa: mockDb.siswa.map(s => ({ id: s.id, nama: s.nama, ...mockAkt(s.id) })) }),
  saveKeaktifan: p => { mockAktHari(p.idSiswa).splice(0); if (p.jenis) mockAktHari(p.idSiswa).push({ id: 'KA|' + p.idSiswa, jenis: p.jenis, poin: p.jenis === 'Benar' ? 2 : 1, jam: '07.30' }); return { totalPoin: mockAkt(p.idSiswa).totalPoin }; },
  tambahKeaktifan: p => { const h = mockAktHari(p.idSiswa), id = 'KA|' + (p.idEntri || Date.now()); if (!h.some(x => x.id === id)) h.push({ id, jenis: p.jenis, poin: p.jenis === 'Benar' ? 2 : 1, jam: jamSekarang() }); const { hari, totalPoin } = mockAkt(p.idSiswa); return { hari, totalPoin }; },
  hapusKeaktifan: p => { const h = mockAktHari(p.idSiswa), i = h.findIndex(x => x.id === p.id); if (i >= 0) h.splice(i, 1); const { hari, totalPoin } = mockAkt(p.idSiswa); return { hari, totalPoin }; },
  getNilai: () => ({ terkunci: mockDb.kunci, kkm: 75, kkmKhusus: Object.fromEntries(mockDb.siswa.filter(s => s.kkmKhusus != null).map(s => [s.id, s.kkmKhusus])), tugasList: mockTugasKeluar(), penyesuaian: mockDb.adj,
    siswa: mockDb.siswa.map((s, i) => ({ id: s.id, nama: s.nama, tugas: mockDb.nilai[i][0], uts: mockDb.nilai[i][1], uas: i === 11 ? null : mockDb.nilai[i][2], tugasNilai: { ...(mockDb.nt[s.id] || {}) } })) }),
  saveNilai: p => { p.items.forEach(it => { const i = mockDb.siswa.findIndex(x => x.id === it.idSiswa); if (i < 0) return;
    if (it.tugasNilai) { const m = mockDb.nt[it.idSiswa] = {}; Object.entries(it.tugasNilai).forEach(([k, v]) => { if (v != null) m[k] = v; }); }
    mockDb.nilai[i] = [it.tugasNilai ? mockDb.nilai[i][0] : it.tugas, it.uts, it.uas]; });
    if (mockDb.tugas.length) mockSinkronTugas(); return { jumlah: p.items.length }; },
  saveTugas: p => { if (p.id) Object.assign(mockDb.tugas.find(t => t.id === p.id), { judul: p.judul, catatan: p.catatan, tanggal: p.tanggal });
    else mockDb.tugas.push({ id: 't' + Date.now(), judul: p.judul, catatan: p.catatan, tanggal: p.tanggal }); return { id: p.id || mockDb.tugas[mockDb.tugas.length - 1].id }; },
  deleteTugas: p => { mockDb.tugas = mockDb.tugas.filter(t => t.id !== p.id); Object.values(mockDb.nt).forEach(m => delete m[p.id]); mockSinkronTugas(); return { id: p.id }; },
  previewModeKatrol: p => { const r = mockRekap(), kkm = r.kkm, mn = Number(p.min) || kkm, mx = Number(p.max) || 95, xs = r.siswa.filter(x => x.nilaiAsli != null);
    const lo = Math.min(...xs.map(x => x.nilaiAsli)), hi = Math.max(...xs.map(x => x.nilaiAsli));
    return { kkm, min: mn, max: mx, siswa: xs.sort((a, b) => a.nilaiAsli - b.nilaiAsli).map(x => ({ nama: x.nama, nilaiAsli: x.nilaiAsli, akhirAdil: x.nilaiAkhir, tuntasAdil: x.tuntas,
      akhirTuntas: Math.max(mn, Math.round(Math.max(mn + (x.nilaiAsli - lo) / ((hi - lo) || 1) * (mx - mn), Math.min(x.nilaiAsli, mx)))) })).map(x => ({ ...x, tuntasRentang: x.akhirTuntas >= kkm })) }; },
  setPenilaianKhusus: p => { const s = mockDb.siswa.find(x => x.id === p.id); s.kkmKhusus = p.aktif ? p.kkmKhusus : null; return { id: p.id, kkmKhusus: s.kkmKhusus }; },
  kunciNilai: p => { if (!p.kunci && String(p.konfirmasi).toUpperCase() !== 'BUKA') throw apiError('Ketik BUKA untuk membuka kunci.', 'VALIDATION');
    mockDb.kunci = p.kunci ? isoHari(0) + ' ' + new Date().toTimeString().slice(0, 5) : ''; mockDb.rw.unshift({ waktu: isoHari(0) + ' ' + new Date().toTimeString().slice(0, 5), nama: 'Semua siswa', komponen: 'Kunci nilai', lama: null, baru: null, keterangan: p.kunci ? 'Nilai dikunci' : 'Kunci dibuka' }); return { terkunci: !!p.kunci }; },
  getRiwayatNilai: p => ({ total: mockDb.rw.length, riwayat: mockDb.rw.filter(r => !p.idSiswa || r.idSiswa === p.idSiswa) }),
  previewImporNilai: p => ({ token: 'imn', kolomNilai: 'Total score', kolom: ['Nama Lengkap', 'Total score'], jumlahValid: 3, jumlahGagal: 1, tanpaNilai: mockDb.siswa.slice(3).map(s => s.nama),
    rows: [[mockDb.siswa[0].nama.toLowerCase(), mockDb.siswa[0].nama, 80, 'nama'], [mockDb.siswa[1].nama.split(' ')[0], mockDb.siswa[1].nama, 70, 'nama mirip'], ['0012345680', mockDb.siswa[2].nama, 90, 'NISN']]
      .map((x, i) => ({ baris: i + 2, namaBerkas: x[0], siswa: x[1], cara: x[3], nilai: x[2], valid: true, pesan: 'Siap (cocok lewat ' + x[3] + ')' }))
      .concat([{ baris: 5, namaBerkas: 'Zaki', siswa: '', nilai: 100, valid: false, pesan: 'Siswa tidak ditemukan di kelas ini' }]) }),
  simpanImporNilai: () => { [80, 70, 90].forEach((v, i) => { mockDb.nilai[i][1] = v; }); return { jumlah: 3, tujuan: 'uts' }; },
  saveModeKatrol: p => { Object.assign(mockDb.adj, { modeKatrol: p.mode, katrolMin: p.mode === 'tuntas' ? (Number(p.min) || 75) : null, katrolMax: p.mode === 'tuntas' ? (Number(p.max) || 95) : null });
    return { mode: p.mode, min: mockDb.adj.katrolMin, max: mockDb.adj.katrolMax }; },
  savePenyesuaian: p => { if (p.poin && (!p.alasan || p.alasan.length < 3)) throw apiError('Tulis alasan penyesuaian.', 'VALIDATION');
    mockDb.adj = { poin: p.poin, efektif: p.poin > 0 ? Math.min(p.poin, 3) : p.poin, alasan: p.alasan, riwayat: [{ poin: p.poin, alasan: p.alasan, waktu: isoHari(0) + ' ' + new Date().toTimeString().slice(0, 5) }].concat(mockDb.adj.riwayat).slice(0, 20) }; return mockDb.adj; },
  getPengaturan: () => { const d = JSON.parse(JSON.stringify(mockDb.setting)); Object.assign(d.global, { semesterNama: 'Semester Genap 2025/2026', semesterMulai: '2026-01-05', namaGuru: 'Ibu Ratna Sari', sapaan: 'Bu Ratna', peran: 'Guru Matematika', namaSekolah: 'UPT SMP Negeri 4 Gresik' }, mockDb.setting.global); return d; },
  savePengaturan: p => { Object.assign(mockDb.setting.global, p.global); mockDb.setting.perKelas = mockDb.setting.perKelas.map(x => Object.assign({}, x, (p.perKelas || []).find(y => y.idKelas === x.idKelas) || {})); return { tersimpan: true }; },
  saveAgenda: p => { const id = p.id || 'a' + Date.now(), a = mockDb.setting.agenda, i = a.findIndex(x => x.id === id); const row = { id, judul: p.judul, keterangan: p.keterangan, tanggal: p.tanggal }; if (i > -1) a[i] = row; else a.push(row); return { id }; },
  deleteAgenda: p => { mockDb.setting.agenda = mockDb.setting.agenda.filter(x => x.id !== p.id); return { id: p.id }; },
  getRekap: () => Object.assign(mockRekap(), { penyesuaian: mockDb.adj }),
  exportRekap: p => ({ namaBerkas: 'Rekap Kelas 8A Matematika (demo).csv', mimeType: 'text/csv', base64: btoa('No;Nama;Nilai Akhir\n' + mockRekap().siswa.map((x, i) => (i + 1) + ';' + x.nama + ';' + x.nilaiAkhir).join('\n')), jumlahBaris: 12 })
};
/* ---- Mode demo v1.3: jadwal, jurnal, remedial, rapor, pemeliharaan ---- */
mockDb.siswa.forEach((s, i) => { s.aktif = true; s.catatan = i === 7 ? 'Perlu pendampingan membaca soal cerita; duduk di depan.' : ''; });
mockDb.jadwal = (() => {
  const d = new Date(), h = d.getDay() === 0 ? 7 : d.getDay(), m = d.getHours() * 60 + d.getMinutes();
  const j = x => { x = Math.max(0, Math.min(1439, x)); return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };
  const awal = Math.floor((m - 30) / 5) * 5;
  return [
    { id: 'w1', hari: h, jamMulai: j(awal), jamSelesai: j(awal + 80), idKelas: 'k8a', idMapel: 'm1', ruang: 'R. 8A' },
    { id: 'w2', hari: h, jamMulai: j(awal + 100), jamSelesai: j(awal + 180), idKelas: 'k8b', idMapel: 'm1', ruang: 'R. 8B' },
    { id: 'w3', hari: h === 1 ? 2 : 1, jamMulai: '07:00', jamSelesai: '08:20', idKelas: 'k9a', idMapel: 'm1', ruang: 'R. 9A' },
    { id: 'w4', hari: h === 3 ? 4 : 3, jamMulai: '10:00', jamSelesai: '11:20', idKelas: 'k8a', idMapel: 'm2', ruang: 'Lab Komputer' }];
})();
mockDb.jurnal = { ['k8a|m1|' + isoHari(-1)]: { tanggal: isoHari(-1), materi: 'Bilangan bulat negatif', kegiatan: 'Latihan soal berpasangan', catatan: 'Kelas kondusif', menonjol: ['s2', 's4'] } };
mockDb.remedial = { 'remedial|s8': { nilai: 72, tanggal: isoHari(-3), catatan: 'Tes ulang tertulis', percobaan: 1 }, 'pengayaan|s4': { nilai: 96, tanggal: isoHari(-2), catatan: 'Soal olimpiade', percobaan: 1 } };
mockDb.cadangan = [1, 8, 15].map((x, i) => ({ id: 'cad' + i, nama: 'Cadangan REKAPIN ' + isoHari(-x) + ' 21.00 (otomatis)', dibuat: isoHari(-x) + ' 21:00', url: '#' }));
mockDb.tugas = [{ id: 'tg1', judul: 'LKS Bilangan Bulat', catatan: 'LKS hal. 12–14 nomor 1–10', tanggal: isoHari(-9) },
  { id: 'tg2', judul: 'Rangkuman Pecahan', catatan: 'Rangkuman di buku tulis, ditandatangani orang tua', tanggal: isoHari(-5) },
  { id: 'tg3', judul: 'Kuis Aljabar', catatan: 'Kuis tertulis 10 soal di kelas', tanggal: isoHari(-2) }];
mockDb.nt = {}; mockDb.adj = { poin: 0, alasan: '', riwayat: [] }; mockDb.kunci = '';
mockDb.siswa[4].kkmKhusus = 60;
mockDb.rw = [{ waktu: isoHari(-1) + ' 10:12', idSiswa: mockDb.siswa[0].id, nama: mockDb.siswa[0].nama, komponen: 'UTS', lama: 72, baru: 78, keterangan: '' },
  { waktu: isoHari(-2) + ' 08:40', idSiswa: mockDb.siswa[2].id, nama: mockDb.siswa[2].nama, komponen: 'Tugas: Kuis Aljabar', lama: null, baru: 85, keterangan: 'Impor Excel' },
  { waktu: isoHari(-3) + ' 13:05', idSiswa: '', nama: 'Semua siswa', komponen: 'Penyesuaian kelas', lama: 0, baru: 3, keterangan: 'Soal UAS terlalu sulit' }];
mockDb.siswa.forEach((s, i) => { const b = mockDb.nilai[i][0] || 75; mockDb.nt[s.id] = {};
  mockDb.tugas.forEach((t, k) => { if ((i + k) % 7 !== 3) mockDb.nt[s.id][t.id] = Math.max(40, Math.min(100, b + ((i * 3 + k * 5) % 9) - 4)); }); });
const mockTugasKeluar = () => mockDb.tugas.map((t, i) => ({ ...t, kode: 'T' + (i + 1), terisi: mockDb.siswa.filter(s => (mockDb.nt[s.id] || {})[t.id] != null).length }));
function mockSinkronTugas() {
  const din = mockDb.tugas.filter(t => mockDb.siswa.some(s => (mockDb.nt[s.id] || {})[t.id] != null));
  mockDb.siswa.forEach((s, i) => { mockDb.nilai[i][0] = din.length ? Math.round(din.reduce((a, t) => a + ((mockDb.nt[s.id] || {})[t.id] ?? 0), 0) / din.length * 100) / 100 : null; });
}
mockSinkronTugas();
const mockNamaKelas = id => (mockDb.kelas.find(k => k.id === id) || {}).nama || '';
const mockNamaMapel = id => (mockDb.mapel.find(m => m.id === id) || {}).nama || '';
const mockJadwalKeluar = () => mockDb.jadwal.map(b => ({ ...b, namaHari: ['', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'][b.hari], namaKelas: mockNamaKelas(b.idKelas), namaMapel: mockNamaMapel(b.idMapel) }))
  .sort((a, b) => a.hari - b.hari || a.jamMulai.localeCompare(b.jamMulai));
Object.assign(MOCK, {
  getSiswaKelas: () => mockDb.siswa.map(s => ({ ...s })),
  setStatusSiswa: p => { const s = mockDb.siswa.find(x => x.id === p.id); if (p.status === 'nonaktif' && !p.alasan) throw apiError('Tulis alasan singkat.', 'VALIDATION'); Object.assign(s, { aktif: p.status === 'aktif', alasanNonaktif: p.alasan || '', tglNonaktif: p.status === 'aktif' ? '' : isoHari(0) }); return { id: p.id, status: p.status }; },
  saveCatatanSiswa: p => { mockDb.siswa.find(x => x.id === p.id).catatan = p.catatan; return { id: p.id, catatan: p.catatan }; },
  getJadwal: () => ({ semester: 'Semester Genap 2025/2026', semesterJadwal: 'Semester Genap 2025/2026', perluUnggah: false, baris: mockJadwalKeluar() }),
  previewJadwal: () => ({ token: 'jdw', jumlahValid: 3, jumlahGagal: 1, rows: [
    { baris: 2, namaHari: 'Senin', jamMulai: '07:00', jamSelesai: '08:20', kelas: 'Kelas 8A', mapel: 'Matematika', valid: true, pesan: 'Siap' },
    { baris: 3, namaHari: 'Senin', jamMulai: '08:20', jamSelesai: '09:40', kelas: 'Kelas 7B', mapel: 'Informatika', valid: true, pesan: 'Siap (kelas baru dibuat)' },
    { baris: 4, namaHari: 'Selasa', jamMulai: '10:00', jamSelesai: '11:20', kelas: 'Kelas 9A', mapel: 'Matematika', valid: true, pesan: 'Siap' },
    { baris: 5, namaHari: 'Rabu', jamMulai: '10:00', jamSelesai: '09:00', kelas: 'Kelas 8A', mapel: 'Matematika', valid: false, pesan: 'Jam selesai sebelum jam mulai' }] }),
  simpanJadwal: () => ({ jumlah: 3, kelasBaru: 1, mapelBaru: 0, semester: 'Semester Genap 2025/2026' }),
  saveJadwalBaris: p => { const row = { id: p.id || 'w' + Date.now(), hari: Number(p.hari), jamMulai: p.jamMulai, jamSelesai: p.jamSelesai, idKelas: p.idKelas, idMapel: p.idMapel, ruang: p.ruang }; const i = mockDb.jadwal.findIndex(x => x.id === row.id); if (i > -1) mockDb.jadwal[i] = row; else mockDb.jadwal.push(row); return { id: row.id }; },
  deleteJadwalBaris: p => { mockDb.jadwal = mockDb.jadwal.filter(x => x.id !== p.id); return { id: p.id }; },
  getJurnal: p => { const k = [p.idKelas, p.idMapel].join('|'), j = mockDb.jurnal[k + '|' + p.tanggal] || null;
    const seb = Object.keys(mockDb.jurnal).filter(x => x.startsWith(k + '|') && x.slice(-10) < p.tanggal).sort().pop();
    return { jurnal: j, sebelumnya: seb ? { tanggal: mockDb.jurnal[seb].tanggal, materi: mockDb.jurnal[seb].materi } : null }; },
  getDaftarJurnal: p => ({ jurnal: Object.keys(mockDb.jurnal).filter(x => x.startsWith(p.idKelas + '|' + p.idMapel + '|')).sort().reverse()
    .map(x => ({ ...mockDb.jurnal[x], namaMenonjol: (mockDb.jurnal[x].menonjol || []).map(id => (mockDb.siswa.find(s => s.id === id) || {}).nama).filter(Boolean) })) }),
  saveJurnal: p => { if (!p.materi) throw apiError('Isi materi yang diajarkan.', 'VALIDATION'); mockDb.jurnal[[p.idKelas, p.idMapel, p.tanggal].join('|')] = { tanggal: p.tanggal, materi: p.materi, kegiatan: p.kegiatan, catatan: p.catatan, menonjol: p.menonjol }; return { tanggal: p.tanggal }; },
  deleteJurnal: p => { delete mockDb.jurnal[[p.idKelas, p.idMapel, p.tanggal].join('|')]; return { tanggal: p.tanggal }; },
  getRemedial: () => {
    const r = mockRekap();
    const siswa = r.siswa.map(s => { const rem = mockDb.remedial['remedial|' + s.id] || null, pg = mockDb.remedial['pengayaan|' + s.id] || null;
      const status = s.nilaiAsli == null ? 'belum' : s.nilaiAsli >= r.kkm ? 'tuntas' : rem && rem.nilai >= r.kkm ? 'tuntas-remedial' : 'perlu';
      return { id: s.id, nama: s.nama, nilaiAsli: s.nilaiAsli, nilaiAkhir: status === 'tuntas-remedial' ? r.kkm : s.nilaiAkhir, status, remedial: rem, pengayaan: pg }; });
    const hit = st => siswa.filter(x => x.status === st).length;
    return { kkm: r.kkm, naikKkm: true, ringkas: { perlu: hit('perlu'), tuntasRemedial: hit('tuntas-remedial'), tuntas: hit('tuntas'), belum: hit('belum') }, siswa };
  },
  saveRemedial: p => { const k = p.jenis + '|' + p.idSiswa; if (p.nilai == null) delete mockDb.remedial[k]; else mockDb.remedial[k] = { nilai: p.nilai, tanggal: p.tanggal, catatan: p.catatan, percobaan: (mockDb.remedial[k] ? mockDb.remedial[k].percobaan + 1 : 1) }; return { id: k }; },
  getRaporSiswa: p => {
    const r = mockRekap(), i = Math.max(0, r.siswa.findIndex(x => x.id === p.idSiswa)), s = r.siswa[i], sw = mockDb.siswa[i], t = s.H + s.S + s.I + s.A;
    const labels = r.trenKeaktifan.labels, rata = v => Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10;
    return { siswa: { id: sw.id, nama: sw.nama, nisn: sw.nisn, kelas: 'Kelas 8A', aktif: sw.aktif !== false, catatan: sw.catatan || '' },
      mapel: [{ id: 'm1', nama: 'Matematika' }, { id: 'm2', nama: 'Informatika' }], idMapel: p.idMapel || 'm1', namaMapel: mockNamaMapel(p.idMapel || 'm1'),
      dari: '2026-01-05', sampai: isoHari(0), kkm: r.kkm, sekolah: 'UPT SMP Negeri 4 Gresik', guru: 'Ibu Ratna Sari', semester: 'Semester Genap 2025/2026',
      kehadiran: { H: s.H, S: s.S, I: s.I, A: s.A, persen: Math.round(s.H / t * 1000) / 10, rataKelas: 93.1, tidakHadir: s.absen },
      keaktifan: { benar: s.benar, salah: s.salah, totalPoin: s.totalPoin, skor: s.skorKeaktifan, rataKelas: rata(r.siswa.map(x => x.skorKeaktifan)), labels,
        siswa: labels.map((x, k) => 2 + ((i + k) % 3)), kelas: labels.map((x, k) => 2 + (k % 2) * .5) },
      nilai: { tugas: mockDb.nilai[i][0], uts: mockDb.nilai[i][1], uas: mockDb.nilai[i][2], asli: s.nilaiAsli, katrol: s.nilaiKatrol, akhir: s.nilaiAkhir, tuntas: s.tuntas, viaRemedial: false, rataKelas: rata(r.siswa.map(x => x.nilaiAkhir)) },
      remedial: mockDb.remedial['remedial|' + sw.id] || null, pengayaan: mockDb.remedial['pengayaan|' + sw.id] || null,
      sorotan: Object.values(mockDb.jurnal).filter(j => (j.menonjol || []).includes(sw.id)).map(j => ({ tanggal: j.tanggal, materi: j.materi })),
      tugasBelum: mockTugasKeluar().filter(t => t.terisi > 0 && (mockDb.nt[sw.id] || {})[t.id] == null).map(t => ({ kode: t.kode, judul: t.judul, catatan: t.catatan, tanggal: t.tanggal })), penyesuaian: mockDb.adj.poin };
  },
  getPemeliharaan: () => ({ semester: { nama: 'Semester Genap 2025/2026', mulai: '2026-01-05' }, usulan: { nama: 'Semester Ganjil 2026/2027', mulai: '2026-07-01', tahunAjaranBaru: true },
    cadanganOtomatis: mockDb.cadOto !== false, pemicuTerpasang: mockDb.cadOto !== false, cadanganTerakhir: mockDb.cadangan[0] ? mockDb.cadangan[0].dibuat : '', cadangan: mockDb.cadangan,
    arsip: [{ semester: 'Semester Ganjil 2025/2026', dari: '2025-07-14', sampai: '2025-12-20', url: '#', dibuat: '2025-12-22 10:00' }],
    jumlah: { absensi: 1284, keaktifan: 960, nilai: 142, jurnal: 38, siswaNonaktif: mockDb.siswa.filter(s => s.aktif === false).length } }),
  buatCadangan: () => { const c = { id: 'cad' + Date.now(), nama: 'Cadangan REKAPIN ' + isoHari(0) + ' (manual)', dibuat: isoHari(0) + ' ' + new Date().toTimeString().slice(0, 5), url: '#' }; mockDb.cadangan.unshift(c); mockDb.cadangan = mockDb.cadangan.slice(0, 8); return c; },
  aturCadanganOtomatis: p => { mockDb.cadOto = !!p.aktif; return { aktif: !!p.aktif, terpasang: !!p.aktif }; },
  pulihkanCadangan: p => { if (p.konfirmasi !== 'PULIHKAN') throw apiError('Ketik PULIHKAN untuk melanjutkan.', 'VALIDATION'); return { dipulihkan: 'cadangan', url: '#' }; },
  tutupSemester: p => { if (String(p.konfirmasi).toLowerCase() !== 'semester genap 2025/2026') throw apiError('Ketik nama semester yang ditutup persis: Semester Genap 2025/2026', 'VALIDATION'); return { arsip: { nama: 'Arsip REKAPIN — Semester Genap 2025/2026', url: '#' }, semesterBaru: p.semesterBaru, mulai: p.mulaiBaru, dihapus: {} }; },
  segarkanData: () => ({ segar: true }),
  getDataContoh: () => mockDb.contoh ? { ada: true, idKelas: 'kc', idMapel: 'm1', namaKelas: 'Kelas Contoh', jumlahSiswa: 30 } : { ada: false },
  buatDataContoh: () => { if (mockDb.contoh) throw apiError('Data contoh sudah ada. Hapus dulu bila ingin membuat ulang.', 'CONFLICT');
    mockDb.contoh = true; mockDb.kelas.push({ id: 'kc', nama: 'Kelas Contoh', idMapel: 'm1', namaMapel: 'Matematika', jumlahSiswa: 30, contoh: true });
    return { idKelas: 'kc', idMapel: 'm1', namaKelas: 'Kelas Contoh', jumlahSiswa: 30, pertemuan: 10 }; },
  hapusDataContoh: () => { mockDb.contoh = false; mockDb.kelas = mockDb.kelas.filter(k => k.id !== 'kc'); return { dihapus: true, namaKelas: 'Kelas Contoh' }; },
  ujiLayanan: () => ({ semuaOk: true, waktu: isoHari(0), langkah: [['Membuka database', 'Database — REKAPIN'], ['Folder Ekspor dan Impor', 'Ada'], ['Membuat spreadsheet sementara', 'Dibuat'], ['Unduh Excel (.xlsx)', '6 KB'], ['Unduh PDF', '18 KB'], ['Impor Excel (layanan Drive)', 'NISN terbaca: 0012345678']].map(([nama, pesan], i) => ({ nama, ok: true, pesan, ms: 400 + i * 350 })) })
});
{
  const dashLama = MOCK.getDashboardData;
  MOCK.getDashboardData = () => Object.assign(dashLama(), { jadwal: { perluUnggah: false, semester: 'Semester Genap 2025/2026', hariIni: mockJadwalKeluar().filter(b => b.hari === (new Date().getDay() || 7)) } });
}
/* ---------- v1.6 mode demo: CP & TP, deskripsi, perbandingan kelas, penyedia AI ---------- */
mockDb.cp = [{ id: 'cp1', idMapel: 'm1', fase: 'D', elemen: 'Bilangan', teks: 'Di akhir fase D, peserta didik dapat membaca, menulis, dan membandingkan bilangan bulat, bilangan rasional dan irasional, bilangan desimal, bilangan berpangkat bulat dan akar, bilangan dalam notasi ilmiah; dapat menerapkan operasi aritmetika pada bilangan real, dan memberikan estimasi/perkiraan dalam menyelesaikan masalah (termasuk berkaitan dengan literasi finansial); dapat menggunakan faktorisasi prima dan pengertian rasio (skala, proporsi, dan laju perubahan) dalam penyelesaian masalah.' }];
mockDb.tp = [
  { id: 'tp1', idMapel: 'm1', idCP: 'cp1', tingkat: 8, semester: 2, deskripsi: 'Peserta didik dapat membandingkan dan mengurutkan bilangan bulat dan bilangan rasional', frasa: 'membandingkan bilangan bulat dan rasional' },
  { id: 'tp2', idMapel: 'm1', idCP: 'cp1', tingkat: 8, semester: 2, deskripsi: 'Peserta didik dapat menerapkan operasi hitung bilangan berpangkat bulat dan bentuk akar', frasa: 'operasi bilangan berpangkat dan akar' },
  { id: 'tp3', idMapel: 'm1', idCP: 'cp1', tingkat: 8, semester: 2, deskripsi: 'Peserta didik dapat menyelesaikan masalah kontekstual yang berkaitan dengan rasio dan proporsi', frasa: 'masalah rasio dan proporsi' }];
mockDb.tugas[0].idTP = 'tp1'; mockDb.tugas[1].idTP = 'tp2'; mockDb.tugas[2].idTP = 'tp2';
mockDb.tplDes = { atas: 'Menunjukkan penguasaan yang baik dalam {tp}.', bawah: 'Perlu bimbingan dalam {tp}.', naik: 'Perlu peningkatan dalam {tp}.' };
mockDb.ai = [['AI-001', 'Google Gemini', 'gemini-flash-latest', 'gemini', 'https://generativelanguage.googleapis.com/v1beta', 'https://aistudio.google.com/apikey'],
  ['AI-002', 'Groq', 'openai/gpt-oss-120b', 'openai', 'https://api.groq.com/openai/v1', 'https://console.groq.com/keys'],
  ['AI-003', 'OpenRouter', 'openrouter/free', 'openai', 'https://openrouter.ai/api/v1', 'https://openrouter.ai/settings/keys'],
  ['AI-004', 'Mistral', 'mistral-small-latest', 'openai', 'https://api.mistral.ai/v1', 'https://console.mistral.ai/api-keys']]
  .map(([id, penyedia, model, jenis, endpoint, kunciUrl], i) => ({ id, penyedia, model, jenis, endpoint, kunciUrl, urutan: i + 1, aktif: true, preset: ['gemini', 'groq', 'openrouter', 'mistral'][i], batas: '', punyaKunci: false, kunci: '', hariIni: 0, berhasil: 0, gagal: 0, rataMs: 0, errTerakhir: '', dingin: false }));
const mockTPKeluar = () => { const n = {}; return mockDb.tp.slice().sort((a, b) => (a.tingkat || 99) - (b.tingkat || 99) || (a.semester || 9) - (b.semester || 9))
  .map(t => { const k = t.tingkat || '-'; n[k] = (n[k] || 0) + 1; return { ...t, elemen: (mockDb.cp.find(c => c.id === t.idCP) || {}).elemen || '', kode: (t.tingkat ? t.tingkat + '.' : '') + n[k] }; }); };
function mockAsli(tg, ut, ua, skA, skB) {
  if ([tg, ut, ua].some(v => v == null)) return null;
  let j = 0, b = 0; [[tg, 20], [ut, 30], [ua, 30], [skA, 10], [skB, 10]].forEach(([v, w]) => { if (v != null) { j += v * w; b += w; } });
  let a = j / b; const adj = mockDb.adj.efektif ?? mockDb.adj.poin ?? 0; if (adj) a = Math.max(0, Math.min(100, a + adj));
  return Math.round(a * 100) / 100;
}
function mockHasil(s, i, tg, ut, ua) {
  const r = mockRekap().siswa[i] || {}, tot = (r.H || 0) + (r.S || 0) + (r.I || 0) + (r.A || 0), skB = tot ? Math.round(r.H / tot * 1000) / 10 : null, kkm = s.kkmKhusus ?? 75;
  const asli = mockAsli(tg, ut, ua, r.skorKeaktifan ?? null, skB), rem = (mockDb.remedial['remedial|' + s.id] || {}).nilai;
  if (asli == null) return { asli: null, akhir: null, katrol: null, tuntas: null, viaRemedial: false, lewatKatrol: false, remedial: rem ?? null, kkm, skorAktif: r.skorKeaktifan ?? null, skorAbsen: skB };
  let akhir, katrol = null, tuntas = asli >= kkm, via = false;
  if (tuntas) akhir = Math.max(kkm, Math.min(Math.round(asli), 95));
  else { katrol = Math.max(Math.min(65, kkm - 10), Math.min(Math.round(65 + asli / kkm * (kkm - 1 - 65)), kkm - 1)); akhir = katrol; if (rem != null && rem >= kkm) { akhir = Math.max(kkm, akhir); tuntas = true; via = true; } }
  return { asli, akhir, katrol, tuntas, viaRemedial: via, lewatKatrol: false, remedial: rem ?? null, kkm, skorAktif: r.skorKeaktifan ?? null, skorAbsen: skB };
}
function mockNilaiTP() {
  const din = mockDb.tugas.filter(t => t.idTP && mockDb.siswa.some(s => (mockDb.nt[s.id] || {})[t.id] != null)), kodeT = Object.fromEntries(mockDb.tugas.map((t, i) => [t.id, 'T' + (i + 1)]));
  const tp = mockTPKeluar().filter(x => din.some(t => t.idTP === x.id)), nilai = {};
  mockDb.siswa.forEach(s => { nilai[s.id] = {}; tp.forEach(x => { const ts = din.filter(t => t.idTP === x.id); nilai[s.id][x.id] = Math.round(ts.reduce((a, t) => a + ((mockDb.nt[s.id] || {})[t.id] ?? 0), 0) / ts.length * 10) / 10; }); });
  return { tp: tp.map(x => ({ ...x, tugas: din.filter(t => t.idTP === x.id).map(t => kodeT[t.id]) })), nilai };
}
function mockDeskripsi(nama, nilaiTP, tp, kkm) {
  const isi = (tpl, f) => { const t = tpl.replace(/\{tp\}/g, f).replace(/\{nama\}/g, nama).trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
  const gab = a => a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + (a.some(x => / dan /.test(x)) ? ', serta ' : ' dan ') + a[a.length - 1];
  const v = tp.filter(t => nilaiTP[t.id] != null).map((t, i) => ({ t, v: nilaiTP[t.id], i })); if (!v.length) return '';
  const turun = v.slice().sort((a, b) => b.v - a.v || a.i - b.i), naik = v.slice().sort((a, b) => a.v - b.v || a.i - b.i), T = mockDb.tplDes;
  const tuntas = turun.filter(x => x.v >= kkm), kurang = naik.filter(x => x.v < kkm), kal = [];
  if (kurang.length) { if (tuntas.length) kal.push(isi(T.atas, gab(tuntas.slice(0, 2).map(x => x.t.frasa)))); kal.push(isi(T.bawah, gab(kurang.slice(0, 2).map(x => x.t.frasa)))); }
  else { kal.push(isi(T.atas, gab(tuntas.slice(0, v.length >= 2 ? Math.min(2, v.length - 1) : 1).map(x => x.t.frasa)))); if (v.length >= 2) kal.push(isi(T.naik, naik[0].t.frasa)); }
  return kal.join(' ');
}
{
  const getNilaiLama = MOCK.getNilai, saveTugasLama = MOCK.saveTugas, raporLama = MOCK.getRaporSiswa;
  MOCK.getNilai = p => {
    const d = getNilaiLama(p), tp = mockTPKeluar();
    d.bobot = { tugas: 20, uts: 30, uas: 30, keaktifan: 10, absensi: 10 }; d.tpList = tp; d.tingkat = 8; d.modeKatrol = { mode: 'adil' };
    d.penyesuaian = Object.assign({}, d.penyesuaian, { efektif: mockDb.adj.efektif ?? mockDb.adj.poin ?? 0 });
    d.tugasList = d.tugasList.map(t => ({ ...t, idTP: t.idTP || '', kodeTP: (tp.find(x => x.id === t.idTP) || {}).kode || '' }));
    const din = mockDb.tugas.filter(t => mockDb.siswa.some(s => (mockDb.nt[s.id] || {})[t.id] != null));
    d.siswa.forEach((s, i) => { const sw = mockDb.siswa[i], tg = din.length ? Math.round(din.reduce((a, t) => a + ((mockDb.nt[s.id] || {})[t.id] ?? 0), 0) / din.length * 100) / 100 : s.tugas;
      s.hasil = mockHasil(sw, i, tg, s.uts, s.uas); });
    return d;
  };
  MOCK.saveTugas = p => { const r = saveTugasLama(p); const t = mockDb.tugas.find(x => x.id === r.id); if (t && p.idTP !== undefined) t.idTP = p.idTP || ''; return r; };
  MOCK.getRaporSiswa = p => {
    const d = raporLama(p), nt = mockNilaiTP(), sw = mockDb.siswa.find(x => x.id === d.siswa.id) || {}, mine = nt.nilai[sw.id] || {};
    d.capaian = { tp: nt.tp.map(t => ({ kode: t.kode, frasa: t.frasa, deskripsi: t.deskripsi, nilai: mine[t.id] ?? null })), deskripsi: mockDeskripsi(sw.nama, mine, nt.tp, sw.kkmKhusus ?? 75) };
    return d;
  };
  const dashLama = MOCK.getDashboardData;
  MOCK.getDashboardData = () => {
    const d = dashLama();
    d.perhatian = [
      { idSiswa: 's8', nama: 'Hendra Wijaya', kelas: 'Kelas 8A', jenis: 'alpa', alasan: '3× alpa', alasanList: [{ jenis: 'alpa', teks: '3× alpa' }, { jenis: 'kkm', teks: 'Nilai 62 < KKM 75' }, { jenis: 'tugas', teks: '2 tugas belum' }] },
      { idSiswa: 's12', nama: 'Joko Santoso', kelas: 'Kelas 8A', jenis: 'kkm', alasan: 'Nilai 66 < KKM 75', alasanList: [{ jenis: 'kkm', teks: 'Nilai 66 < KKM 75' }, { jenis: 'turun', teks: 'UAS turun 12 poin' }] },
      { idSiswa: 's6', nama: 'Fajar Ramadhan', kelas: 'Kelas 8A', jenis: 'hadir', alasan: 'Hadir 74%', alasanList: [{ jenis: 'hadir', teks: 'Hadir 74%' }, { jenis: 'kkm', teks: 'Nilai 68 < KKM 75' }] },
      { idSiswa: 's3', nama: 'Bagas Saputra', kelas: 'Kelas 8B', jenis: 'tugas', alasan: '3 tugas belum', alasanList: [{ jenis: 'tugas', teks: '3 tugas belum' }] },
      { idSiswa: 's10', nama: 'Indah Lestari', kelas: 'Kelas 9A', jenis: 'turun', alasan: 'UAS turun 15 poin', alasanList: [{ jenis: 'turun', teks: 'UAS turun 15 poin' }] },
      { idSiswa: 's2', nama: 'Dewi Putri', kelas: 'Kelas 8B', jenis: 'kkm', alasan: 'Nilai 70 < KKM 75', alasanList: [{ jenis: 'kkm', teks: 'Nilai 70 < KKM 75' }] },
      { idSiswa: 's5', nama: 'Eka Wulandari', kelas: 'Kelas 9A', jenis: 'tugas', alasan: '2 tugas belum', alasanList: [{ jenis: 'tugas', teks: '2 tugas belum' }] }];
    d.perhatianTotal = d.perhatian.length; return d;
  };
}
Object.assign(MOCK, {
  getCapaian: p => { const idMapel = mockDb.mapel.some(m => m.id === p.idMapel) ? p.idMapel : 'm1', tp = mockTPKeluar().filter(t => t.idMapel === idMapel);
    return { mapel: mockDb.mapel.map(m => ({ id: m.id, nama: m.nama })), idMapel, kelas: mockDb.kelas.map(k => ({ id: k.id, nama: k.nama, idMapel: k.idMapel, tingkat: Number((k.nama.match(/[789]/) || [''])[0]) || '' })),
      cp: mockDb.cp.filter(c => c.idMapel === idMapel).map(c => ({ ...c, jumlahTP: mockDb.tp.filter(t => t.idCP === c.id).length })),
      tp: tp.map(t => ({ ...t, jumlahTugas: mockDb.tugas.filter(x => x.idTP === t.id).length })), template: { ...mockDb.tplDes },
      ai: { siap: mockDb.ai.some(a => a.aktif && a.punyaKunci), penyedia: mockDb.ai.filter(a => a.aktif && a.punyaKunci).map(a => a.penyedia + ' · ' + a.model) } }; },
  saveCP: p => { if (!p.teks || p.teks.length < 20) throw apiError('Tempel teks CP (minimal 20 huruf).', 'VALIDATION');
    if (p.id) Object.assign(mockDb.cp.find(c => c.id === p.id), { elemen: p.elemen, fase: p.fase, teks: p.teks }); else mockDb.cp.push({ id: 'cp' + Date.now(), idMapel: p.idMapel, elemen: p.elemen, fase: p.fase || 'D', teks: p.teks }); return { id: p.id || 'cp' }; },
  deleteCP: p => { mockDb.cp = mockDb.cp.filter(c => c.id !== p.id); mockDb.tp.forEach(t => { if (t.idCP === p.id) t.idCP = ''; }); return { id: p.id }; },
  turunkanTP: p => {
    if (!mockDb.ai.some(a => a.aktif && a.punyaKunci)) throw apiError('Kunci API AI belum diisi. Buka Pengaturan → Penyedia AI, tempel kunci Gemini, lalu Simpan.', 'AI_BELUM');
    const c = mockDb.cp.find(x => x.id === p.idCP), tk = Number(p.tingkat) || '';
    const dasar = [['membaca, menulis, dan membandingkan bilangan bulat dan rasional', 'membandingkan bilangan bulat dan rasional', 7, 1], ['menerapkan operasi hitung bilangan bulat dan pecahan', 'operasi hitung bilangan bulat dan pecahan', 7, 1],
      ['menggunakan faktorisasi prima untuk menentukan KPK dan FPB', 'faktorisasi prima, KPK, dan FPB', 7, 2], ['menyelesaikan masalah rasio, skala, dan proporsi', 'masalah rasio, skala, dan proporsi', 7, 2],
      ['menerapkan operasi bilangan berpangkat bulat dan bentuk akar', 'operasi bilangan berpangkat dan akar', 8, 1], ['menuliskan bilangan dalam notasi ilmiah', 'notasi ilmiah', 8, 1], ['memberikan estimasi dalam masalah literasi finansial', 'estimasi pada literasi finansial', 9, 1]];
    return { draf: dasar.filter(x => !tk || x[2] === tk).concat(tk ? [] : []).map(x => ({ deskripsi: 'Peserta didik dapat ' + x[0], frasa: x[1], tingkat: tk || x[2], semester: x[3] })).slice(0, 8)
      .concat(tk && tk !== 7 ? [{ deskripsi: 'Peserta didik dapat ' + dasar[0][0], frasa: dasar[0][1], tingkat: tk, semester: 1 }] : []), penyedia: 'Google Gemini', model: 'gemini-flash-latest (demo)', ms: 6400, elemen: c ? c.elemen : '' };
  },
  saveTP: p => { const row = { idMapel: p.idMapel, idCP: p.idCP || '', deskripsi: p.deskripsi, frasa: p.frasa || p.deskripsi.replace(/^peserta didik (dapat|mampu)\s+/i, ''), tingkat: Number(p.tingkat) || '', semester: Number(p.semester) || '' };
    if (p.id) Object.assign(mockDb.tp.find(t => t.id === p.id), row); else mockDb.tp.push({ id: 'tp' + Date.now(), ...row }); return { id: p.id || 'tp' }; },
  simpanTPBanyak: p => { p.items.forEach((it, i) => mockDb.tp.push({ id: 'tp' + Date.now() + i, idMapel: p.idMapel, idCP: p.idCP || '', deskripsi: it.deskripsi, frasa: it.frasa || it.deskripsi, tingkat: Number(it.tingkat) || '', semester: Number(it.semester) || '' })); return { jumlah: p.items.length }; },
  deleteTP: p => { mockDb.tp = mockDb.tp.filter(t => t.id !== p.id); mockDb.tugas.forEach(t => { if (t.idTP === p.id) t.idTP = ''; }); return { id: p.id }; },
  saveDeskripsiTemplate: p => { if (![p.atas, p.bawah, p.naik].every(x => String(x).includes('{tp}'))) throw apiError('Setiap kalimat deskripsi harus memuat {tp}.', 'VALIDATION'); mockDb.tplDes = { atas: p.atas, bawah: p.bawah, naik: p.naik }; return { tersimpan: true }; },
  getDeskripsiKelas: p => {
    const nt = mockNilaiTP(), r = Object.fromEntries(mockRekap().siswa.map(x => [x.id, x]));
    return { kkm: 75, contoh: false, tp: nt.tp.map(t => ({ id: t.id, kode: t.kode, frasa: t.frasa, deskripsi: t.deskripsi, tugas: t.tugas })), jumlahTPMapel: mockDb.tp.length,
      tugasTanpaTP: mockDb.tugas.filter(t => !t.idTP).length, template: { ...mockDb.tplDes },
      siswa: mockDb.siswa.map(s => ({ id: s.id, nama: s.nama, nisn: s.nisn, nilaiAkhir: (r[s.id] || {}).nilaiAkhir ?? null, kkm: s.kkmKhusus ?? 75, kkmKhusus: s.kkmKhusus ?? null, nilaiTP: nt.nilai[s.id] || {}, deskripsi: mockDeskripsi(s.nama, nt.nilai[s.id] || {}, nt.tp, s.kkmKhusus ?? 75) })) };
  },
  getBandingKelas: p => ({ idMapel: p.idMapel || 'm1', mapel: mockDb.mapel.map(m => ({ id: m.id, nama: m.nama })),
    kelas: [{ id: 'k8a', nama: 'Kelas 8A', jumlahSiswa: 12, dinilai: 12, rataAkhir: 80.6, persenTuntas: 75, persenHadir: 94.4, rataKeaktifan: 78.2 },
      { id: 'k8b', nama: 'Kelas 8B', jumlahSiswa: 35, dinilai: 33, rataAkhir: 77.9, persenTuntas: 66.7, persenHadir: 91.2, rataKeaktifan: 70.5 },
      { id: 'k9a', nama: 'Kelas 9A', jumlahSiswa: 36, dinilai: 36, rataAkhir: 83.1, persenTuntas: 86.1, persenHadir: 96, rataKeaktifan: 82.4 }].map(k => ({ ...k, contoh: false, pertemuan: 18, kkm: 75 })),
    rataSemua: { rataAkhir: 80.5, persenTuntas: 75.9, persenHadir: 93.9, rataKeaktifan: 77 } }),
  'ai.list': () => ({ data: mockDb.ai.map(a => ({ ...a })) }),
  'ai.katalog': () => ({ data: { kebutuhan: 'teks', urutan: ['gemini', 'groq', 'openrouter', 'mistral'], preset: {
    gemini: { penyedia: 'Google Gemini', jenis: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta', kunciUrl: 'https://aistudio.google.com/apikey', batas: '', model: [{ id: 'gemini-flash-latest', ket: 'Flash terbaru (alias)', gambar: true }, { id: 'gemini-flash-lite-latest', ket: 'Flash-Lite terbaru (alias)', gambar: true }, { id: 'gemini-3.7-flash', ket: 'Gemini 3.7 Flash', gambar: true }] },
    groq: { penyedia: 'Groq', jenis: 'openai', endpoint: 'https://api.groq.com/openai/v1', kunciUrl: 'https://console.groq.com/keys', batas: '', model: [{ id: 'openai/gpt-oss-120b', ket: 'GPT-OSS 120B', gambar: false }, { id: 'openai/gpt-oss-20b', ket: 'GPT-OSS 20B', gambar: false }] },
    openrouter: { penyedia: 'OpenRouter', jenis: 'openai', endpoint: 'https://openrouter.ai/api/v1', kunciUrl: 'https://openrouter.ai/settings/keys', batas: '', model: [{ id: 'openrouter/free', ket: 'Router model gratis', gambar: true, gratis: true }] },
    mistral: { penyedia: 'Mistral', jenis: 'openai', endpoint: 'https://api.mistral.ai/v1', kunciUrl: 'https://console.mistral.ai/api-keys', batas: '', model: [{ id: 'mistral-small-latest', ket: 'Mistral Small terbaru', gambar: true }] } } } }),
  'ai.model': p => ({ data: { id: p.id, langsung: null, diambil: '', galat: '' } }),
  'ai.uji': p => { const a = mockDb.ai.find(x => x.id === p.id); if (!a.punyaKunci) throw apiError('Kunci API belum diisi.', 'VALIDATION'); return { data: { ms: 820 }, pesan: a.penyedia + ' · ' + a.model + ' tersambung (820 ms, demo).' }; },
  'ai.simpan': p => { if (p.urutanIds) { p.urutanIds.forEach((id, i) => { mockDb.ai.find(a => a.id === id).urutan = i + 1; }); mockDb.ai.sort((a, b) => a.urutan - b.urutan); return { data: null, pesan: 'Urutan prioritas disimpan.' }; }
    const a = mockDb.ai.find(x => x.id === p.id); if (a && p.hanyaModel) { a.model = p.model; return { data: { id: a.id, model: p.model }, pesan: a.penyedia + ' sekarang memakai ' + p.model + '.' }; }
    if (a) { Object.assign(a, { aktif: p.aktif !== false }); return { data: { id: a.id }, pesan: 'Penyedia AI diperbarui.' }; }
    return { data: null, pesan: 'Mode demo: penyedia baru tidak disimpan.' }; },
  'ai.kunci': p => { const a = mockDb.ai.find(x => x.id === p.id), v = String(p.nilai || '').trim(); if (/\s/.test(v)) throw apiError('Format kunci API tidak valid (tanpa spasi).', 'VALIDATION');
    if (v === '__HAPUS__') { a.punyaKunci = false; a.kunci = ''; } else { a.punyaKunci = true; a.kunci = v.slice(0, 4) + '••••••' + v.slice(-3); } return { data: { id: a.id, ada: a.punyaKunci, samar: a.kunci }, pesan: 'Kunci API ' + a.penyedia + ' tersimpan (demo).' }; },
  'ai.hapus': () => ({ data: null, pesan: 'Mode demo: penyedia tidak dihapus.' })
});

/* v1.6.2: catatan keaktifan contoh — siswa boleh maju berkali-kali dalam sehari */
function mockAktHari(id) {
  if (!mockDb.aktifHari) { mockDb.aktifHari = {}; Object.entries(mockDb.aktif).forEach(([k, j], n) => { mockDb.aktifHari[k] = [{ id: 'KA|m' + n, jenis: j, poin: j === 'Benar' ? 2 : 1, jam: '07.' + String(20 + n * 3).padStart(2, '0') }]; });
    mockDb.aktifHari.s1.push({ id: 'KA|m90', jenis: 'Salah', poin: 1, jam: '07.52' }, { id: 'KA|m91', jenis: 'Benar', poin: 2, jam: '08.05' }); }
  return mockDb.aktifHari[id] || (mockDb.aktifHari[id] = []);
}
function mockAkt(id) {
  const i = mockDb.siswa.findIndex(x => x.id === id), hari = mockAktHari(id).map(x => ({ ...x }));
  return { hari, jenis: hari.length ? hari[hari.length - 1].jenis : '', totalPoin: 20 + (i * 7) % 19 + hari.reduce((a, x) => a + x.poin, 0) };
}
const MOCK_EMPTY = {
  getJadwal: () => ({ semester: 'Semester Genap 2025/2026', semesterJadwal: '', perluUnggah: true, baris: [] }),
  getDaftarJurnal: () => ({ jurnal: [] }),
  getRemedial: () => ({ kkm: 75, naikKkm: true, ringkas: { perlu: 0, tuntasRemedial: 0, tuntas: 0, belum: 0 }, siswa: [] }),
  getDashboardData: () => ({ stats: { jumlahSiswa: 0, jumlahKelas: 0, kehadiranHariIni: null, rataNilaiAkhir: null }, trenKehadiran: { labels: [], values: [] }, ketuntasan: { tuntas: 0, katrol: 0, belum: 0 }, agenda: [], perhatian: [], jadwal: { perluUnggah: true, semester: 'Semester Genap 2025/2026', hariIni: [] } }),
  getKelasMapel: () => ({ kelas: [], mapel: [] }),
  getSiswaKelas: () => [],
  getAbsensi: () => ({ tersimpan: false, siswa: [] }),
  getKeaktifan: () => ({ poinBenar: 2, poinSalah: 1, siswa: [] }),
  getNilai: () => ({ siswa: [] }),
  getPengaturan: () => ({ global: mockDb.setting.global, perKelas: [], agenda: [] }),
  getRekap: () => ({ kkm: 75, totalPertemuan: 0, siswa: [], trenKeaktifan: { labels: [], values: [] }, perubahanKeaktifan: null }),
  getCapaian: () => ({ mapel: [], idMapel: '', cp: [], tp: [], kelas: [], template: { ...mockDb.tplDes }, ai: { siap: false, penyedia: [] } }),
  getDeskripsiKelas: () => ({ kkm: 75, contoh: false, tp: [], jumlahTPMapel: 0, tugasTanpaTP: 0, template: { ...mockDb.tplDes }, siswa: [] }),
  getBandingKelas: () => ({ idMapel: '', mapel: [], kelas: [], rataSemua: {} })
};
/** Mode demo: meniru server (latensi 120–200 ms, format respons sama). */
function demoKirim(req) {
  return new Promise(ok => setTimeout(() => {
    let token = req.token;
    const jalankan = (action, p) => {
      try {
        const isRead = BACA.has(action) && action !== 'getAllConfig';
        if (action !== 'authLogin' && token !== 'demo-token') throw apiError('Sesi berakhir. Masukkan PIN lagi.', 'AUTH_REQUIRED');
        if (isRead && MOCK_STATE === 'error') throw apiError('Data tidak bisa dimuat. Periksa koneksi internet lalu coba lagi.', 'SERVER');
        if (isRead && MOCK_STATE === 'forbidden') throw apiError('Akses ditolak untuk akun ini.', 'FORBIDDEN');
        if (!MOCK[action]) throw apiError('Aksi ' + action + ' belum ada di mode demo.', 'NOT_FOUND');
        return { ok: true, data: isRead && MOCK_STATE === 'empty' && MOCK_EMPTY[action] ? MOCK_EMPTY[action](p) : MOCK[action](p) };
      } catch (e) { return { ok: false, error: { code: e.code || 'SERVER', message: e.message } }; }
    };
    let res;
    if (req.action === 'batch') res = { ok: true, data: (req.payload.calls || []).map(c => jalankan(c.action, c.payload || {})) };
    else {
      const p = Object.assign({}, req.payload), ses = p._sesudah; delete p._sesudah;
      res = jalankan(req.action, p);
      if (res.ok && req.action === 'authLogin') token = res.data.token;
      if (res.ok && ses) res.sesudah = ses.map(c => jalankan(c[0], c[1] || {}));
    }
    res.ms = 0; res.v = APP_VERSI + '-demo';
    ok(JSON.parse(JSON.stringify(res)));
  }, 120 + Math.random() * 80));
}

// ════════════════════════════════════════════════════════
// BAGIAN 1: INISIALISASI & NAVIGASI SPA
// ════════════════════════════════════════════════════════
const PAGE_TITLES = { dashboard: 'Dashboard', kelasMapel: 'Kelas & Mapel', absensi: 'Absensi Harian', keaktifan: 'Keaktifan Harian', nilai: 'Input Nilai', rekap: 'Rekap & Laporan', pengaturan: 'Pengaturan' };
const SECTION_LOADERS = { dashboard: loadDashboard, kelasMapel: loadKelasMapel, absensi: loadAbsensi, keaktifan: loadKeaktifan, nilai: loadNilai, rekap: loadRekap, pengaturan: loadSettings };
const BOTTOM_NAV = ['dashboard', 'absensi', 'keaktifan', 'nilai'];
const state = {
  config: {}, current: 'dashboard',
  km: null, pick: { idKelas: '', idMapel: '' }, kmTab: 'kelas', kelasPage: 1, selectedKelas: null, siswaKelas: [],
  absensi: { siswa: [], selected: new Set(), saved: true },
  keaktifan: { siswa: [], poinBenar: 2, poinSalah: 1 },
  nilai: { siswa: [], dirty: false },
  settings: null, setTab: 'global',
  rekap: { data: null, tab: 'nilai', rentang: 'semester' },
  agenda: []
};

document.addEventListener('DOMContentLoaded', initApp);

/** Navigasi SPA. Menahan perpindahan jika ada nilai yang belum disimpan. */
async function navigateTo(sectionId, opts = {}) {
  if (!document.getElementById('section-' + sectionId)) sectionId = 'dashboard';
  if (!opts.force && state.current === 'nilai' && sectionId !== 'nilai' && state.nilai.dirty) {
    const ok = await confirmDialog({ title: 'Tinggalkan tanpa menyimpan?', message: 'Perubahan nilai di halaman ini belum disimpan dan akan hilang.', confirmLabel: 'Tinggalkan halaman', danger: true });
    if (!ok) { if (opts.fromHash) history.pushState(null, '', '#/nilai'); return; }
    state.nilai.dirty = false;
  }
  if (USE_HASH && !opts.fromHash && location.hash !== '#/' + sectionId) history.pushState(null, '', '#/' + sectionId);
  const pindah = state.current !== sectionId;
  state.current = sectionId;
  const tukar = () => {
    document.querySelectorAll('.content-section').forEach(s => s.classList.toggle('active', s.id === 'section-' + sectionId));
    document.querySelectorAll('.sidebar-nav .nav-link, .bottom-nav a').forEach(link => {
      const on = link.dataset.section === sectionId;
      link.classList.toggle('active', on);
      on ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current');
    });
    const more = document.querySelector('.bottom-nav button');
    if (more) more.classList.toggle('active', !BOTTOM_NAV.includes(sectionId));
    document.getElementById('pageTitle').textContent = PAGE_TITLES[sectionId] || 'Halaman';
    document.title = (PAGE_TITLES[sectionId] || '') + ' · ' + (state.config.appName || 'REKAPIN');
    closeSidebar();
    window.scrollTo(0, 0);
    updateIndicators();
    reveal(document.getElementById('section-' + sectionId));
  };
  if (pindah && !opts.initial) { withViewTransition(tukar); popNav(sectionId); } else tukar();
  if (!opts.initial) document.getElementById('mainContent').focus({ preventScroll: true });
  if (sectionId !== 'absensi') { clearBulk(); kirimAbsTertunda(); }
  if (SECTION_LOADERS[sectionId]) SECTION_LOADERS[sectionId]();
}

function applyConfig(config = {}) {
  state.config = config;
  if (config.appName) document.getElementById('appTitle').textContent = config.appName;
  if (config.schoolName) document.getElementById('appSubtitle').textContent = config.schoolName;
  if (config.semester) document.getElementById('semesterLabel').textContent = config.semester;
  if (config.schoolName) { el('loginSekolah').textContent = config.schoolName; el('appLogo').alt = 'Logo ' + config.schoolName; }
  if (config.logoUrl) el('appLogo').src = config.logoUrl;
  if (config.userName) {
    document.getElementById('userName').textContent = config.userName;
    document.getElementById('userAvatar').textContent = inisial(config.userName);
  }
  if (config.role) document.getElementById('userRole').textContent = config.role;
  if (state.dashData) renderGreeting();
}

const isoToday = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const inisial = nama => String(nama || '').replace(/^(Ibu|Bapak|Bu|Pak)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'G';
const formatDesimal = (n, d = 1) => n == null || n === '' ? '–' : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d });
const formatTglPendek = iso => new Date(iso + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
const formatTglPanjang = iso => new Date(iso + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
const STATUS_NAMA = { H: 'Hadir', S: 'Sakit', I: 'Izin', A: 'Alpa' };
const STATUS_IKON = { H: 'bi-check-lg', S: 'bi-thermometer-half', I: 'bi-envelope', A: 'bi-x-lg' };

// ════════════════════════════════════════════════════════
// BAGIAN 2: MODE GELAP
// ════════════════════════════════════════════════════════
function toggleDarkMode(btn, evt) {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  const x = evt && evt.clientX ? evt.clientX : innerWidth - 40, y = evt && evt.clientY ? evt.clientY : 30;
  if (!document.startViewTransition || prefersReduced()) return applyTheme(next);
  const root = document.documentElement;
  root.classList.add('vt-theme');
  try {
    const vt = document.startViewTransition(() => applyTheme(next));
    vt.ready.then(() => {
      const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
      root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
    vt.finished.finally(() => root.classList.remove('vt-theme'));
  } catch (e) { root.classList.remove('vt-theme'); applyTheme(next); }
}
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-bs-theme', theme);
  try { localStorage.setItem('theme', theme); } catch (e) {}
  syncThemeButton(theme);
  updateChartsTheme(theme);
}
/** Tombol bulan/matahari di topbar (#darkModeToggle). */
function syncThemeButton(theme) {
  const b = document.getElementById('darkModeToggle');
  b.setAttribute('aria-pressed', theme === 'dark');
  b.setAttribute('aria-label', theme === 'dark' ? 'Mode terang' : 'Mode gelap');
  b.innerHTML = `<i class="bi ${theme === 'dark' ? 'bi-sun' : 'bi-moon'}" aria-hidden="true"></i>`;
}

// ════════════════════════════════════════════════════════
// BAGIAN 3: SHELL PULAU — sidebar ringkas (desktop), sheet Lainnya (HP)
// ════════════════════════════════════════════════════════
/** Kunci sidebar: tetap terbuka dan mendorong isi. Tanpa kunci: ringkas jadi ikon, melebar saat kursor masuk. */
function toggleSidebar() {
  const pinned = document.documentElement.classList.toggle('sidebar-pinned');
  try { localStorage.setItem('sidebarPinned', pinned ? '1' : '0'); } catch (e) { }
  syncSidebarPin();
  setTimeout(() => { updateIndicators(); Object.values(chartInstances).forEach(c => c.resize()); }, 340);
}
function syncSidebarPin() {
  const on = document.documentElement.classList.contains('sidebar-pinned');
  document.querySelectorAll('[data-action="toggle-sidebar"]').forEach(b => {
    b.setAttribute('aria-pressed', String(on));
    const i = b.querySelector('i'); if (i) i.className = on ? 'bi bi-pin-angle-fill' : 'bi bi-pin-angle';
    const t = b.querySelector('.hide-mini'); if (t) t.textContent = on ? 'Lepas kunci' : 'Kunci sidebar';
    if (on) b.removeAttribute('data-tip'); else b.setAttribute('data-tip', 'Kunci sidebar');
  });
}
/** HP memakai navigasi bawah + sheet Lainnya; fungsi dipertahankan untuk kompatibilitas. */
function closeSidebar() {
  const m = document.getElementById('formModal');
  if (m && m.classList.contains('show') && m.querySelector('.more-sheet')) bootstrap.Modal.getOrCreateInstance(m).hide();
}
/** Sheet "Lainnya": kartu dan ikonnya muncul berurutan. */
function openMoreSheet() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const bisaPasang = !document.getElementById('btnPasang').hidden;
  const kartu = [
    ['a', 'href="#/kelasMapel" data-section="kelasMapel"', 'bi-mortarboard', 'blue', 'Kelas & Mapel', 'Kelas, mapel, siswa'],
    ['a', 'href="#/capaian" data-section="capaian"', 'bi-bullseye', 'yellow', 'CP & TP', 'Deskripsi rapor otomatis'],
    ['a', 'href="#/rekap" data-section="rekap"', 'bi-file-earmark-bar-graph', 'green', 'Rekap', 'Grafik dan unduhan'],
    ['a', 'href="#/pengaturan" data-section="pengaturan"', 'bi-sliders', 'purple', 'Pengaturan', 'Bobot dan rumus katrol'],
    ['a', 'href="#" data-action="goto-agenda"', 'bi-calendar-event', 'yellow', 'Agenda', 'UTS, UAS, tenggat nilai'],
    ['button', 'type="button" data-action="toggle-theme"', dark ? 'bi-sun' : 'bi-moon-stars', 'blue', dark ? 'Mode terang' : 'Mode gelap', 'Ganti tampilan layar'],
    ...(bisaPasang ? [['button', 'type="button" data-action="pasang-app"', 'bi-phone', 'green', 'Pasang aplikasi', 'Ikon di layar HP']] : []),
    ['button', 'type="button" data-action="keluar"', 'bi-box-arrow-left', 'red', 'Keluar', 'Akhiri sesi']
  ];
  const sisa = kartu.length % 2;
  openFormModal({
    title: 'Lainnya', hideFooter: true,
    bodyHtml: `<div class="more-sheet quick-grid">${kartu.map(([tag, attr, ic, warna, judul, sub], i) =>
      `<${tag} ${attr} class="quick${sisa && i === kartu.length - 1 ? ' quick--full' : ''}${warna === 'red' ? ' quick--danger' : ''}" style="--i:${i}" data-bs-dismiss="modal">
        <span class="q-icon ${warna}" aria-hidden="true"><i class="bi ${ic}"></i></span><b>${escapeHtml(judul)}</b><small>${escapeHtml(sub)}</small></${tag}>`).join('')}</div>`
  });
}


// ════════════════════════════════════════════════════════
// BAGIAN 4: UTILITAS UI
// ════════════════════════════════════════════════════════
const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const formatAngka = n => Number(n || 0).toLocaleString('id-ID');
const formatTanggal = d => new Date(d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
const getCssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function hideLoadingOverlay() {
  const el = document.getElementById('loadingOverlay');
  if (!el) return;
  el.style.opacity = '0';
  setTimeout(() => el.remove(), 250);
}

/** Toast: type = success | danger | warning | info ('error' dianggap danger). Masuk pegas, centang tergambar, bilah waktu. */
function showToast(title, message = '', type = 'info') {
  if (type === 'error') type = 'danger';
  const dur = type === 'danger' ? 6000 : 4000;
  const icons = {
    success: '<svg class="check-draw" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    danger: '<i class="bi bi-x-lg" aria-hidden="true"></i>', warning: '<i class="bi bi-exclamation-lg" aria-hidden="true"></i>', info: '<i class="bi bi-info-lg" aria-hidden="true"></i>'
  };
  const box = document.getElementById('toastContainer');
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'toast-card ' + type;
  el.setAttribute('role', type === 'danger' ? 'alert' : 'status');
  el.innerHTML = `<span class="t-icon">${icons[type] || icons.info}</span>
    <div class="grow"><b>${escapeHtml(title)}</b>${message ? `<span>${escapeHtml(message)}</span>` : ''}</div>
    <button type="button" class="icon-btn" aria-label="Tutup"><i class="bi bi-x-lg" aria-hidden="true"></i></button>
    <span class="t-progress" style="animation-duration:${dur}ms"></span>`;
  const tutup = () => { if (!el.isConnected) return; el.classList.add('is-leaving'); setTimeout(() => el.remove(), 220); };
  el.querySelector('button').onclick = tutup;
  let t = setTimeout(tutup, dur);
  el.addEventListener('mouseenter', () => { clearTimeout(t); el.querySelector('.t-progress').style.animationPlayState = 'paused'; });
  el.addEventListener('mouseleave', () => { el.querySelector('.t-progress').style.animationPlayState = ''; t = setTimeout(tutup, 1500); });
  box.appendChild(el);
  if (type === 'success') haptic([8, 40, 8]);
}

/** Skeleton sesuai bentuk konten: table | cards | list | chart | form */
function showLoading(containerId, variant = 'table', rows = 5) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.setAttribute('aria-busy', 'true');
  const sk = (w, h) => `<div class="sk" style="width:${w}%;${h ? 'height:' + h + 'px' : ''}"></div>`;
  const tpl = {
    table: () => `<div class="table-card">${Array.from({ length: rows }, () => `<div class="sk-row">${sk(85)}${sk(50)}${sk(40)}${sk(60)}</div>`).join('')}</div>`,
    cards: () => `<div class="row g-3">${Array.from({ length: rows }, () => '<div class="col-sm-6 col-xl-4"><div class="sk sk-card"></div></div>').join('')}</div>`,
    list: () => `<div class="skeleton">${Array.from({ length: rows }, (_, i) => sk(95 - (i % 3) * 18)).join('')}</div>`,
    chart: () => `<div class="sk" style="height:var(--chart-box-h);border-radius:var(--radius-lg)"></div>`,
    stats: () => `<div class="stat-strip">${Array.from({ length: rows }, () => '<div class="sk sk-card" style="height:148px"></div>').join('')}</div>`,
    hero: () => `<div class="skeleton mt-2">${sk(70, 26)}${sk(45)}<div class="hero-metrics mt-3">${'<div style="height:64px"></div>'.repeat(3)}</div></div>`,
    form: () => `<div class="skeleton">${Array.from({ length: rows }, () => sk(30) + sk(100, 44)).join('')}</div>`
  };
  el.innerHTML = (tpl[variant] || tpl.table)() + '<span class="visually-hidden">Memuat data…</span>';
}

/** Status layar: kind = empty | error | forbidden | done. Ilustrasi garis mengikuti token warna. */
function showState(containerId, kind, opts = {}) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.removeAttribute('aria-busy');
  const def = {
    empty: { icon: 'bi-inbox', title: 'Belum ada data' },
    error: { icon: 'bi-wifi-off', title: 'Data tidak bisa dimuat' },
    forbidden: { icon: 'bi-lock', title: 'Akses terbatas' },
    done: { icon: 'bi-emoji-smile', title: 'Semua beres' }
  }[kind] || {};
  el.innerHTML = `
    <div class="state-box ${kind}" role="${kind === 'error' ? 'alert' : 'status'}">
      ${illus(kind === 'error' ? 'error' : kind === 'forbidden' ? 'lock' : ILUS_DARI_IKON[opts.icon || def.icon] || 'list')}
      <h3>${escapeHtml(opts.title || def.title)}</h3>
      ${opts.text ? `<p>${escapeHtml(opts.text)}</p>` : ''}
      <div class="actions"></div>
    </div>`;
  const actions = el.querySelector('.state-box .actions');
  if (opts.actionLabel && opts.onAction) {
    const b = document.createElement('button');
    b.className = 'btn btn-primary'; b.type = 'button';
    b.innerHTML = `<i class="bi ${opts.actionIcon || 'bi-plus-lg'}" aria-hidden="true"></i> ${escapeHtml(opts.actionLabel)}`;
    b.onclick = opts.onAction; actions.appendChild(b);
  }
  if (opts.retry) {
    const b = document.createElement('button');
    b.className = 'btn btn-secondary'; b.type = 'button';
    b.innerHTML = '<i class="bi bi-arrow-clockwise" aria-hidden="true"></i> Coba lagi';
    b.onclick = opts.retry; actions.appendChild(b);
  }
  if (!actions.children.length) actions.remove();
}
const ILUS_DARI_IKON = { 'bi-mortarboard': 'kelas', 'bi-graph-up': 'chart', 'bi-pie-chart': 'chart', 'bi-calendar': 'calendar', 'bi-calendar-range': 'calendar',
  'bi-emoji-smile': 'done', 'bi-people': 'people', 'bi-search': 'search', 'bi-funnel': 'search', 'bi-book': 'book', 'bi-inbox': 'list' };
/** Ilustrasi garis sederhana (SVG), warna dari token sehingga ikut mode gelap. */
function illus(name) {
  const lib = {
    kelas: '<rect class="bg" x="8" y="66" width="116" height="22" rx="11"/><rect class="ac float" x="24" y="12" width="84" height="54" rx="10"/><path class="ln" d="M38 28h44M38 38h56M38 48h30"/><circle class="ac2" cx="106" cy="66" r="11"/><path d="M101 66l4 4 7-8" fill="none" stroke="var(--chart-2)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    chart: '<rect class="bg" x="10" y="14" width="112" height="70" rx="12"/><rect class="ac2" x="30" y="50" width="12" height="22" rx="3"/><rect class="ac" x="52" y="36" width="12" height="36" rx="3"/><rect class="ac2" x="74" y="44" width="12" height="28" rx="3"/><rect class="ac" x="96" y="28" width="12" height="44" rx="3"/>',
    list: '<rect class="bg" x="14" y="10" width="104" height="78" rx="12"/><circle class="ac" cx="34" cy="32" r="8"/><path class="ln" d="M50 29h44M50 36h28"/><circle class="ac2" cx="34" cy="60" r="8"/><path class="ln" d="M50 57h50M50 64h22"/>',
    people: '<rect class="bg" x="12" y="66" width="108" height="22" rx="11"/><circle class="ac float" cx="50" cy="34" r="14"/><path class="ac" d="M28 70a22 18 0 0 1 44 0z"/><circle class="ac2" cx="86" cy="40" r="11"/><path class="ac2" d="M70 72a16 14 0 0 1 32 0z"/>',
    calendar: '<rect class="ac float" x="24" y="16" width="84" height="68" rx="12"/><path class="ln" d="M24 36h84M46 10v12M86 10v12"/><rect class="ac2" x="40" y="48" width="14" height="12" rx="3"/><rect class="bg" x="60" y="48" width="14" height="12" rx="3"/><rect class="bg" x="80" y="48" width="14" height="12" rx="3"/>',
    book: '<rect class="bg" x="12" y="66" width="108" height="22" rx="11"/><path class="ac float" d="M66 22c-10-6-26-7-38-4v48c12-3 28-2 38 4z"/><path class="ac2" d="M66 22c10-6 26-7 38-4v48c-12-3-28-2-38 4z"/>',
    lock: '<rect class="bg" x="16" y="66" width="100" height="22" rx="11"/><rect class="warn" x="40" y="38" width="52" height="40" rx="10"/><path d="M52 38V28a14 14 0 0 1 28 0v10" fill="none" stroke="var(--warning)" stroke-width="1.6"/><circle cx="66" cy="57" r="4" style="fill:var(--warning)"/>',
    error: '<rect class="bg" x="16" y="66" width="100" height="22" rx="11"/><path class="bad" d="M40 66a16 16 0 0 1 2-32 22 22 0 0 1 42-4 18 18 0 0 1 8 36z"/><path d="M58 44l16 14M74 44L58 58" fill="none" stroke="var(--danger)" stroke-width="2" stroke-linecap="round"/>',
    done: '<circle class="ac2 float" cx="66" cy="46" r="30"/><path d="M52 47l10 10 18-20" fill="none" stroke="var(--chart-2)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>',
    search: '<rect class="bg" x="14" y="66" width="104" height="22" rx="11"/><circle class="ac" cx="60" cy="40" r="22"/><path d="M76 56l18 18" fill="none" stroke="var(--accent-2)" stroke-width="4" stroke-linecap="round"/>'
  };
  return `<svg class="illus" viewBox="0 0 132 96" aria-hidden="true">${lib[name] || lib.list}</svg>`;
}

/** Tangani galat pemuatan layar secara seragam. */
function handleLoadError(containerId, err, retry) {
  if (err && err.code === 'FORBIDDEN') return showState(containerId, 'forbidden', { text: err.message });
  showState(containerId, 'error', { text: (err && err.message) || 'Periksa koneksi internet lalu coba lagi.', retry });
}

/** Tombol sibuk: nonaktif + spinner, lebar tetap. */
function setBusy(btn, on) {
  if (!btn) return;
  if (on) {
    btn.dataset.html = btn.innerHTML;
    btn.style.minWidth = btn.offsetWidth + 'px';
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" aria-hidden="true"></span> ' + escapeHtml(btn.textContent.trim());
  } else if (btn.dataset.html) {
    btn.innerHTML = btn.dataset.html;
  }
  btn.disabled = on; btn.classList.toggle('is-busy', on); btn.setAttribute('aria-busy', on);
}

/** Galat di bawah field (Bootstrap .is-invalid + .invalid-feedback). */
function setFieldError(input, message) {
  input.classList.toggle('is-invalid', !!message);
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
  let fb = input.parentElement.querySelector('.invalid-feedback');
  if (!fb) { fb = document.createElement('div'); fb.className = 'invalid-feedback'; fb.id = input.id + '-err'; input.parentElement.appendChild(fb); }
  input.setAttribute('aria-describedby', [input.dataset.help, fb.id].filter(Boolean).join(' '));
  fb.textContent = message || '';
  return !message;
}

/** Konfirmasi memakai #deleteModal. Resolve true jika dikonfirmasi. */
function confirmDialog({ title, message, confirmLabel = 'Hapus', danger = true }) {
  return new Promise(resolve => {
    const el = document.getElementById('deleteModal');
    document.getElementById('deleteModalTitle').textContent = title;
    document.getElementById('deleteModalBody').textContent = message;
    const btn = document.getElementById('confirmDeleteBtn');
    btn.textContent = confirmLabel;
    btn.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
    const modal = bootstrap.Modal.getOrCreateInstance(el);
    let ok = false;
    btn.onclick = () => { ok = true; modal.hide(); };
    el.addEventListener('hidden.bs.modal', () => resolve(ok), { once: true });
    modal.show();
  });
}

/** Formulir dalam modal. onSubmit(form, saveBtn, modal) boleh async. */
function openFormModal({ title, bodyHtml, saveLabel = 'Simpan', onSubmit, hideFooter = false }) {
  const el = document.getElementById('formModal');
  el.querySelector('.modal-footer').hidden = hideFooter;
  el.classList.toggle('is-menu', hideFooter);
  const form = document.getElementById('formModalForm');
  document.getElementById('formModalTitle').textContent = title;
  document.getElementById('formModalBody').innerHTML = bodyHtml;
  const save = document.getElementById('formModalSave');
  save.textContent = saveLabel;
  save.disabled = false;
  const modal = bootstrap.Modal.getOrCreateInstance(el);
  form.onsubmit = async e => {
    e.preventDefault();
    if (onSubmit) await onSubmit(form, save, modal);
  };
  el.addEventListener('shown.bs.modal', () => { const f = form.querySelector('input,select,textarea'); if (f) f.focus(); }, { once: true });
  modal.show();
  return modal;
}

/** Pratinjau berkas dalam modal (gambar, PDF, berkas Drive). */
function openPreview(url, name = 'Pratinjau dokumen', type = '') {
  const m = String(url).match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/);
  const viewUrl = m ? `https://drive.google.com/file/d/${m[1]}/preview` : url;
  const dlUrl = m ? `https://drive.google.com/uc?export=download&id=${m[1]}` : url;
  const isImg = /^image\//.test(type) || /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(url);
  document.getElementById('previewModalTitle').textContent = name;
  document.getElementById('previewContent').innerHTML = isImg
    ? `<img src="${escapeHtml(viewUrl)}" alt="${escapeHtml(name)}" class="img-fluid rounded" style="max-height:70vh">`
    : `<iframe src="${escapeHtml(viewUrl)}" title="${escapeHtml(name)}" style="width:100%;height:70vh;border:0;border-radius:var(--radius-md)"></iframe>`;
  document.getElementById('downloadBtn').href = dlUrl;
  bootstrap.Modal.getOrCreateInstance(document.getElementById('previewModal')).show();
}

// ════════════════════════════════════════════════════════
// BAGIAN 5: GRAFIK (warna dari token, ikut mode gelap)
// ════════════════════════════════════════════════════════
const chartInstances = {};
const chartBuilders = {};

function renderChart(canvasId, buildConfig) {
  if (!window.Chart) return;
  chartBuilders[canvasId] = buildConfig;
  if (chartInstances[canvasId]) chartInstances[canvasId].destroy();
  Chart.defaults.color = getCssVar('--text-secondary');
  Chart.defaults.borderColor = getCssVar('--border-color');
  Chart.defaults.font.family = getCssVar('--font-body');
  Chart.defaults.font.weight = 600;
  const cfg = buildConfig();
  cfg.options = cfg.options || {};
  cfg.options.animation = prefersReduced() ? false : Object.assign({ duration: 900, easing: 'easeOutQuart' }, cfg.options.animation || {});
  cfg.options.plugins = cfg.options.plugins || {};
  cfg.options.plugins.tooltip = Object.assign({ backgroundColor: getCssVar('--bg-elevated'), titleColor: getCssVar('--text-primary'), bodyColor: getCssVar('--text-secondary'),
    borderColor: getCssVar('--border-color'), borderWidth: 1, padding: 10, cornerRadius: 10, displayColors: false, caretSize: 6 }, cfg.options.plugins.tooltip || {});
  chartInstances[canvasId] = new Chart(document.getElementById(canvasId), cfg);
}
function updateChartsTheme() {
  Object.keys(chartBuilders).forEach(id => { if (document.getElementById(id)) renderChart(id, chartBuilders[id]); });
}


// ════════════════════════════════════════════════════════
// BAGIAN 6: LAYAR — loadX() → callApi() → renderX(data)
// ════════════════════════════════════════════════════════
const el = id => document.getElementById(id);
const clearEls = (...ids) => ids.forEach(id => { const e = el(id); if (e) { e.innerHTML = ''; e.removeAttribute('aria-busy'); } });

/* ---------- Pilihan kelas & mapel (dipakai Absensi, Keaktifan, Nilai, Rekap) ---------- */
function ensurePilihan() {
  return callApi('getKelasMapel').then(d => { state.km = d || { kelas: [], mapel: [] }; return state.km; });
}
function fillFilters(prefix) {
  const kSel = el(prefix + 'Kelas'), mSel = el(prefix + 'Mapel');
  const { kelas, mapel } = state.km;
  if (!state.pick.idKelas || !kelas.some(k => k.id === state.pick.idKelas)) {
    state.pick.idKelas = kelas[0] ? kelas[0].id : '';
    state.pick.idMapel = kelas[0] ? kelas[0].idMapel : '';
  }
  kSel.innerHTML = kelas.map(k => `<option value="${escapeHtml(k.id)}" ${k.id === state.pick.idKelas ? 'selected' : ''}>${escapeHtml(k.nama)}</option>`).join('');
  mSel.innerHTML = mapel.map(m => `<option value="${escapeHtml(m.id)}" ${m.id === state.pick.idMapel ? 'selected' : ''}>${escapeHtml(m.nama)}</option>`).join('');
  kSel.disabled = mSel.disabled = !kelas.length;
}
function readPick(prefix) {
  state.pickManual = isoToday() + '|' + jamSekarang();
  const kSel = el(prefix + 'Kelas'), mSel = el(prefix + 'Mapel');
  if (kSel.value !== state.pick.idKelas) {
    const k = state.km.kelas.find(x => x.id === kSel.value);
    state.pick.idKelas = kSel.value;
    if (k && k.idMapel) { state.pick.idMapel = k.idMapel; mSel.value = k.idMapel; }
  } else state.pick.idMapel = mSel.value;
}
function showNoKelas(containerId) {
  showState(containerId, 'empty', { icon: 'bi-mortarboard', title: 'Belum ada kelas',
    text: 'Tambahkan kelas yang Bapak/Ibu ajar terlebih dahulu, lalu isi absensi dan nilai di sini.',
    actionLabel: 'Tambah kelas', onAction: () => navigateTo('kelasMapel').then(() => setTimeout(openKelasForm, 50)) });
}
/** Pola umum layar berfilter: muat pilihan dulu, lalu data layar. */
function loadWithPick(prefix, containerId, variant, run) {
  const box = el(containerId);
  if (!box.dataset.loaded) showLoading(containerId, variant, 6);
  return ensurePilihan().then(() => pilihDariJadwal(prefix)).then(() => {
    fillFilters(prefix);
    if (!state.km.kelas.length) { box.dataset.loaded = '1'; return showNoKelas(containerId); }
    return run();
  }).catch(err => handleLoadError(containerId, err, () => SECTION_LOADERS[state.current]()));
}

/* ---------- Chip status simpan ---------- */
function setSaveChip(id, kind, retry) {
  const box = el(id);
  const map = {
    ok: ['ok', 'bi-check-circle', 'Tersimpan'], busy: ['busy', 'bi-arrow-repeat', 'Menyimpan…'],
    fail: ['fail', 'bi-exclamation-circle', 'Gagal menyimpan.'], dirty: ['dirty', 'bi-pencil', 'Belum disimpan'],
    antre: ['antre', 'bi-cloud-arrow-up', 'Disimpan di HP, dikirim saat online'], none: null
  };
  const m = map[kind];
  if (!m) { box.innerHTML = ''; return; }
  box.innerHTML = `<span class="save-chip ${m[0]}"><i class="bi ${m[1]}" aria-hidden="true"></i> ${m[2]}</span>`;
  if (retry) {
    const b = document.createElement('button'); b.type = 'button';
    b.textContent = kind === 'fail' ? 'Coba lagi' : 'Simpan sekarang'; b.onclick = retry;
    box.firstElementChild.appendChild(b);
  }
}

/* ══════════ W-01 DASHBOARD ══════════ */
function loadDashboard() {
  const first = !el('dashStats').dataset.loaded;
  if (first) {
    showLoading('dashStats', 'stats', 4); showLoading('dashHeroBody', 'hero'); showLoading('dashTrend', 'chart'); showLoading('dashTuntas', 'chart');
    showLoading('dashAgenda', 'list', 3); showLoading('dashPerhatian', 'list', 3);
  }
  callApi('getDashboardData').then(renderDashboard).catch(err => {
    handleLoadError('dashStats', err, loadDashboard);
    clearEls('dashHeroBody', 'dashTrend', 'dashTuntas', 'dashAgenda', 'dashPerhatian');
    el('dashHeroBody').innerHTML = '<h2 class="hero-title">Data hari ini belum bisa dimuat</h2><p class="mb-0 mt-1 small" style="opacity:.9">Periksa koneksi internet. Data terakhir akan tampil lagi setelah tersambung.</p>';
  });
}

function renderGreeting() {
  const c = state.config;
  el('dashGreeting').innerHTML = `Selamat datang kembali, <b>${escapeHtml(c.sapaan || c.userName || 'Bapak/Ibu')}</b>${c.semester ? ' · ' + escapeHtml(c.semester) : ''}`;
  el('dashHeroDate').lastElementChild.textContent = formatTanggal(new Date());
}

function renderDashboard(data) {
  state.dashData = data;
  const statsEl = el('dashStats');
  statsEl.dataset.loaded = '1'; statsEl.removeAttribute('aria-busy');
  renderGreeting();
  const st = (data && data.stats) || {};
  const bento = statsEl.closest('.bento'), kartuData = ['dashTrend', 'dashTuntas', 'dashPerhatian'].map(id => el(id).closest('.tile'));
  bento.classList.toggle('dash-baru', !st.jumlahKelas);
  kartuData.forEach(t => { t.hidden = !st.jumlahKelas; });
  statsEl.hidden = !st.jumlahKelas;
  if (!st.jumlahKelas) {
    clearEls('dashTrend', 'dashTuntas', 'dashPerhatian', 'dashStats');
    el('dashHeroBody').innerHTML = `<h2 class="hero-title">Mulai dengan menambahkan kelas</h2>
      <p class="mb-0 mt-1 small" style="opacity:.9">Setelah kelas dan siswa ada, absensi, keaktifan, dan nilai bisa diisi dari sini.</p>
      <div class="hero-actions"><a class="btn btn-white" href="#/kelasMapel" data-section="kelasMapel"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah kelas</a>
        <button type="button" class="btn btn-glass" data-action="buat-contoh"><i class="bi bi-magic" aria-hidden="true"></i> Coba dengan data contoh</button></div>
      <div class="hero-foot"><div class="hero-metrics">
        <div><b>1</b><span>Tambah kelas</span></div><div><b>2</b><span>Impor siswa</span></div><div><b>3</b><span>Isi absensi</span></div>
      </div></div>`;
    state.agenda = (data && data.agenda) || []; renderNotif();
    renderAgendaDash();
    return;
  }
  const ph = data.perhatian || [];
  const tr = data.trenKehadiran || {};
  const trVals = tr.values || [];
  const rata7 = trVals.length ? trVals.reduce((a, b) => a + b, 0) / trVals.length : null;

  // Kartu utama: apa yang perlu dikerjakan hari ini
  const hadir = st.kehadiranHariIni;
  el('dashHeroBody').innerHTML = `
    <h2 class="hero-title">${hadir == null ? 'Absensi hari ini belum diisi' : `Kehadiran hari ini <span data-count="${hadir}" data-dec="1" data-suffix="%">${formatDesimal(hadir)}%</span>`}</h2>
    <p class="hero-sub mb-0 mt-1 small" style="opacity:.9">${hadir == null ? 'Mulai dari absensi, lalu catat keaktifan siswa selama pelajaran.' : 'Lanjutkan dengan mencatat keaktifan atau memperbarui nilai.'}</p>
    <div class="hero-actions">
      <a class="btn ${hadir == null ? 'btn-white' : 'btn-glass'}" href="#/absensi" data-section="absensi"><i class="bi bi-clipboard-check" aria-hidden="true"></i> ${hadir == null ? 'Isi absensi' : 'Buka absensi'}</a>
      <a class="btn ${hadir == null ? 'btn-glass' : 'btn-white'}" href="#/keaktifan" data-section="keaktifan"><i class="bi bi-star" aria-hidden="true"></i> Catat keaktifan</a>
      <a class="btn btn-glass" href="#/nilai" data-section="nilai"><i class="bi bi-journal-check" aria-hidden="true"></i> Input nilai</a>
    </div>
    ${heroJadwalHtml(data.jadwal)}
    <div class="hero-foot"><div class="hero-metrics">
      <div><b data-count="${st.jumlahSiswa || 0}">${formatAngka(st.jumlahSiswa)}</b><span>Siswa</span></div>
      <div><b data-count="${st.jumlahKelas || 0}">${formatAngka(st.jumlahKelas)}</b><span>Kelas</span></div>
      <div><b data-count="${ph.length}">${ph.length}</b><span>Perhatian</span></div>
    </div></div>`;

  // Kartu angka: setiap kartu punya visual sendiri
  const C = 2 * Math.PI * 22;
  const ringOff = v => (C * (1 - Math.max(0, Math.min(100, v || 0)) / 100)).toFixed(1);
  const delta = trVals.length > 1 ? trVals[trVals.length - 1] - trVals[0] : null;
  const ringkas = n => n.length > 1 ? n.length + ' hari tercatat' : '1 hari tercatat';
  statsEl.innerHTML = `<div class="stat-strip">
    <div class="stat spotlight" style="--stat-tone: var(--chart-2)">
      <div class="stat-top"><span class="stat-label">Kehadiran hari ini</span><span class="stat-icon green"><i class="bi bi-clipboard-check" aria-hidden="true"></i></span></div>
      <div class="stat-mid"><div class="stat-value">${hadir == null ? '–' : `<span data-count="${hadir}" data-dec="1">${formatDesimal(hadir)}</span><small>%</small>`}</div>
        <svg class="ring" viewBox="0 0 56 56" aria-hidden="true"><circle class="track" cx="28" cy="28" r="22" fill="none" stroke-width="6"/>
          <circle class="value" cx="28" cy="28" r="22" fill="none" stroke-width="6" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}" data-offset="${ringOff(hadir)}"/></svg></div>
      <div class="stat-foot">${hadir == null ? 'Absensi hari ini belum diisi' : 'dari seluruh kelas'}</div>
    </div>
    <div class="stat spotlight" style="--stat-tone: var(--chart-1)">
      <div class="stat-top"><span class="stat-label">Rata-rata hadir 7 hari</span><span class="stat-icon"><i class="bi bi-graph-up" aria-hidden="true"></i></span></div>
      <div class="stat-value">${rata7 == null ? '–' : `<span data-count="${rata7}" data-dec="1">${formatDesimal(rata7)}</span><small>%</small>`}</div>
      ${trVals.length > 1 ? sparkSvg(trVals) : ''}
      <div class="stat-foot"><span>${trVals.length ? ringkas(trVals) : 'Belum ada absensi pekan ini'}</span>${delta == null ? '' : `<span class="delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat'}"><i class="bi ${delta > 0 ? 'bi-arrow-up-short' : delta < 0 ? 'bi-arrow-down-short' : 'bi-dash'}" aria-hidden="true"></i>${formatDesimal(Math.abs(delta))}</span>`}</div>
    </div>
    <div class="stat spotlight" style="--stat-tone: var(--chart-3)">
      <div class="stat-top"><span class="stat-label">Rata-rata nilai akhir</span><span class="stat-icon yellow"><i class="bi bi-star" aria-hidden="true"></i></span></div>
      <div class="stat-value">${st.rataNilaiAkhir == null ? '–' : `<span data-count="${st.rataNilaiAkhir}" data-dec="1">${formatDesimal(st.rataNilaiAkhir)}</span><small>/100</small>`}</div>
      ${st.rataNilaiAkhir == null ? '' : `<div class="meter" role="img" aria-label="Rata-rata nilai akhir ${formatDesimal(st.rataNilaiAkhir)} dari 100"><i style="width:${Math.max(0, Math.min(100, st.rataNilaiAkhir))}%"></i></div>`}
      <div class="stat-foot">${st.rataNilaiAkhir == null ? 'Belum ada nilai akhir' : 'skala 0–100, semua kelas'}</div>
    </div>
    <div class="stat spotlight" style="--stat-tone: var(--chart-5)">
      <div class="stat-top"><span class="stat-label">Perlu perhatian</span><span class="stat-icon red"><i class="bi bi-exclamation-circle" aria-hidden="true"></i></span></div>
      <div class="stat-value"><span data-count="${ph.length}">${ph.length}</span><small>siswa</small></div>
      ${ph.length ? `<div class="stack-avatars" aria-hidden="true">${ph.slice(0, 4).map((p, i) => `<span class="av" style="--av-h:${hueOf(p.nama)};--i:${i}">${escapeHtml(inisial(p.nama))}</span>`).join('')}${ph.length > 4 ? `<span class="av more" style="--i:4">+${ph.length - 4}</span>` : ''}</div>` : ''}
      <div class="stat-foot">${ph.length ? 'alpa, nilai, tugas, atau nilai turun' : 'Tidak ada siswa yang perlu dipantau'}</div>
    </div></div>`;
  hidupkanAngka(el('section-dashboard'));

  // Tren kehadiran
  const trendBox = el('dashTrend'); trendBox.removeAttribute('aria-busy');
  if (trVals.length) {
    trendBox.innerHTML = `<div class="chart-box"><canvas id="dashTrendChart" role="img" aria-label="Grafik kehadiran 7 hari, rata-rata ${formatDesimal(rata7)} persen"></canvas></div>`;
    renderChart('dashTrendChart', () => lineConfig(tr.labels, tr.values, { label: 'Hadir', suffix: '%', min: Math.max(0, Math.floor((Math.min(...tr.values) - 10) / 10) * 10), max: 100 }));
  } else showState('dashTrend', 'empty', { icon: 'bi-graph-up', title: 'Belum ada data kehadiran', text: 'Grafik muncul setelah absensi diisi.', actionLabel: 'Isi absensi', actionIcon: 'bi-clipboard-check', onAction: () => navigateTo('absensi') });

  // Ketuntasan
  const kt = data.ketuntasan || {};
  const total = (kt.tuntas || 0) + (kt.katrol || 0) + (kt.belum || 0);
  const tBox = el('dashTuntas'); tBox.removeAttribute('aria-busy');
  if (total) {
    const pct = v => Math.round(v / total * 100) + '%';
    tBox.innerHTML = `<div class="donut-wrap">
      <div class="donut"><canvas id="dashDonut" role="img" aria-label="Tuntas ${pct(kt.tuntas)}, perlu remedial ${pct(kt.katrol)}, belum dinilai ${pct(kt.belum)}"></canvas>
        <div class="donut-center"><b>${formatAngka(total)}</b><small>Siswa</small></div></div>
      <ul class="donut-legend">
        <li style="--sw: var(--chart-2)"><span class="sw"></span><span class="lbl">Tuntas</span><span class="val">${pct(kt.tuntas)}</span></li>
        <li style="--sw: var(--chart-3)"><span class="sw"></span><span class="lbl">Perlu remedial</span><span class="val">${pct(kt.katrol)}</span></li>
        <li style="--sw: var(--chart-4)"><span class="sw"></span><span class="lbl">Belum dinilai</span><span class="val">${pct(kt.belum)}</span></li>
      </ul></div>`;
    renderChart('dashDonut', () => donutConfig(['Tuntas', 'Perlu remedial', 'Belum dinilai'], [kt.tuntas, kt.katrol, kt.belum], ['--chart-2', '--chart-3', '--chart-4']));
  } else showState('dashTuntas', 'empty', { icon: 'bi-pie-chart', title: 'Belum ada nilai akhir', text: 'Distribusi muncul setelah nilai tugas, UTS, dan UAS diisi.', actionLabel: 'Isi nilai', actionIcon: 'bi-journal-check', onAction: () => navigateTo('nilai') });

  // Agenda (linimasa: titik pertama bercahaya)
  state.agenda = data.agenda || [];
  renderNotif();
  renderAgendaDash();

  // Perhatian
  renderPerhatianDash(ph);
}
function renderAgendaDash() {
  const ag = el('dashAgenda'); ag.removeAttribute('aria-busy');
  const upcoming = state.agenda.filter(a => a.tanggal >= isoToday()).sort((a, b) => a.tanggal.localeCompare(b.tanggal)).slice(0, 4);
  if (upcoming.length) {
    ag.innerHTML = `<ul class="timeline">${upcoming.map((a, i) => `
      <li class="${i === 0 ? 'now' : ''}"><div class="time">${a.tanggal === isoToday() ? 'Hari ini' : formatTglPanjang(a.tanggal)}</div>
        <div class="what">${escapeHtml(a.judul)}</div>${a.keterangan ? `<div class="desc">${escapeHtml(a.keterangan)}</div>` : ''}</li>`).join('')}</ul>`;
  } else showState('dashAgenda', 'empty', { icon: 'bi-calendar', title: 'Belum ada agenda', text: 'Catat jadwal UTS, UAS, atau batas input nilai agar tidak terlewat.', actionLabel: 'Tambah agenda', onAction: () => openAgendaFromAnywhere() });
}
function renderPerhatianDash(ph) {
  const pBox = el('dashPerhatian'); pBox.removeAttribute('aria-busy');
  const total = ((state.dashData || {}).perhatianTotal) || ph.length, tampil = ph.slice(0, 6);
  const cnt = el('dashPerhatianCount'); cnt.textContent = total ? total + ' siswa' : ''; cnt.hidden = !total;
  if (ph.length) {
    pBox.innerHTML = `<ul class="list-rows rows-pad">${tampil.map(barisPerhatian).join('')}</ul>${total > tampil.length ? `<div class="ph-more"><button type="button" class="btn btn-secondary btn-sm" data-action="perhatian-semua">Lihat semua (${total})</button></div>` : ''}`;
  } else showState('dashPerhatian', 'done', { icon: 'bi-emoji-smile', title: 'Semua siswa aman', text: 'Tidak ada siswa dengan alpa berulang, kehadiran rendah, nilai di bawah KKM, tugas tertunggak, atau nilai turun.' });
}

/** Sparkline SVG (garis tergambar + isian lembut). */
function sparkSvg(vals) {
  const w = 160, h = 38, min = Math.min(...vals), max = Math.max(...vals), span = (max - min) || 1;
  const pts = vals.map((v, i) => [i / (vals.length - 1) * w, h - 4 - (v - min) / span * (h - 8)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const len = pts.reduce((a, p, i) => i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0, 0).toFixed(0);
  const last = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true" style="--len:${len}">
    <path class="area" d="${line} L${w} ${h} L0 ${h}Z"/><path class="line" d="${line}"/><circle class="end" cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="3.5"/></svg>`;
}

function renderNotif() {
  const today = isoToday(), limit = isoHari(7);
  const soon = state.agenda.filter(a => a.tanggal >= today && a.tanggal <= limit).sort((a, b) => a.tanggal.localeCompare(b.tanggal));
  el('notifDot').hidden = !soon.length;
  el('notifBtn').setAttribute('aria-label', soon.length ? `Pengingat agenda, ${soon.length} dalam 7 hari` : 'Pengingat agenda');
  el('notifMenu').innerHTML = '<h6 class="dropdown-header">Pengingat 7 hari ke depan</h6>' + (soon.length
    ? soon.map(a => `<a class="dropdown-item d-flex justify-content-between gap-3" href="#" data-action="goto-agenda"><span>${escapeHtml(a.judul)}</span><span class="text-muted">${formatTglPendek(a.tanggal)}</span></a>`).join('')
    : '<p class="px-3 py-2 mb-0 text-muted small">Tidak ada agenda dalam 7 hari ke depan.</p>');
}

/* Konfigurasi grafik (warna selalu dari token) */
function lineConfig(labels, values, o = {}) {
  const c = getCssVar('--chart-1');
  return {
    type: 'line',
    data: { labels, datasets: [{ label: o.label || '', data: values, fill: true, borderColor: c, borderWidth: 2,
      backgroundColor: ctx => { const g = ctx.chart.ctx.createLinearGradient(0, 0, 0, ctx.chart.height); g.addColorStop(0, `rgba(${getCssVar('--accent-2-rgb')}, .18)`); g.addColorStop(1, `rgba(${getCssVar('--accent-2-rgb')}, 0)`); return g; },
      pointBackgroundColor: getCssVar('--bg-card'), pointBorderColor: c, pointBorderWidth: 2, pointRadius: 4, pointHoverRadius: 7, pointHitRadius: 14, tension: .35 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: t => ` ${o.label || ''} ${formatDesimal(t.parsed.y)}${o.suffix || ''}` } } },
      scales: { y: { min: o.min, max: o.max, ticks: { callback: v => v + (o.suffix || ''), stepSize: 10 }, grid: { color: getCssVar('--border-color') }, border: { dash: [4, 4], display: false } },
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 10 } } } }
  };
}
function donutConfig(labels, values, tokenColors) {
  return {
    type: 'doughnut',
    data: { labels, datasets: [{ data: values, backgroundColor: tokenColors.map(getCssVar), borderColor: getCssVar('--bg-card'), borderWidth: 3, hoverOffset: 6, borderRadius: 4 }] },
    options: { maintainAspectRatio: false, cutout: '72%', plugins: { legend: { display: false } } }
  };
}
function openAgendaFromAnywhere() {
  state.setTab = 'agenda';
  navigateTo('pengaturan').then(() => setTimeout(() => openAgendaForm(), 450));
}

/* ══════════ W-02 KELAS & MAPEL ══════════ */
function loadKelasMapel() {
  if (!el('tableKelas').dataset.loaded) { showLoading('tableKelas', 'table', 4); showLoading('kelasDetail', 'list', 5); showLoading('listMapel', 'cards', 3); }
  ensurePilihan(true).then(renderKelasMapel).catch(err => {
    handleLoadError('tableKelas', err, loadKelasMapel); clearEls('kelasDetail');
    handleLoadError('listMapel', err, loadKelasMapel);
  });
}

function renderKelasMapel(km) {
  state.km = km;
  el('tableKelas').dataset.loaded = '1';
  setTab('km', state.kmTab);
  renderKelasTable();
  renderMapelList();
}

function renderKelasTable() {
  const box = el('tableKelas'); box.removeAttribute('aria-busy');
  const rows = state.km.kelas;
  if (!rows.length) {
    el('kelasDetail').closest('.kelas-detail-col').hidden = true;
    clearEls('kelasDetail');
    return showState('tableKelas', 'empty', { icon: 'bi-mortarboard', title: 'Belum ada kelas', text: 'Tambahkan kelas satu per satu, atau impor kelas dan siswa sekaligus dari Excel.', actionLabel: 'Tambah kelas', onAction: openKelasForm });
  }
  el('kelasDetail').closest('.kelas-detail-col').hidden = false;
  const per = 10, pages = Math.max(1, Math.ceil(rows.length / per));
  state.kelasPage = Math.min(state.kelasPage, pages);
  const start = (state.kelasPage - 1) * per, view = rows.slice(start, start + per);
  if (!state.selectedKelas || !rows.some(k => k.id === state.selectedKelas)) state.selectedKelas = rows[0].id;
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
    <thead><tr><th class="th-upper">Nama kelas</th><th class="th-upper">Mata pelajaran</th><th class="th-upper num">Jumlah siswa</th><th class="th-upper text-end">Aksi</th></tr></thead>
    <tbody>${view.map(k => `<tr class="row-click ${k.id === state.selectedKelas ? 'is-selected' : ''}" data-action="pilih-kelas" data-id="${escapeHtml(k.id)}" tabindex="0" aria-selected="${k.id === state.selectedKelas}">
      <td data-label="Kelas" class="cell-title"><span class="cell-main">${escapeHtml(k.nama)}${k.contoh ? ' <span class="badge-st i badge-contoh">Contoh</span>' : ''}${k.rentang ? ` <span class="badge-st s badge-contoh" title="Rentang nilai khusus">Rentang ${k.rentang.min ?? 'KKM'}–${k.rentang.max ?? 'atas'}</span>` : ''}</span></td>
      <td data-label="Mapel">${escapeHtml(k.namaMapel || '–')}</td>
      <td data-label="Siswa" class="num">${formatAngka(k.jumlahSiswa)}</td>
      <td data-label=""><div class="row-actions">
        <button type="button" class="btn-icon" data-action="edit-kelas" data-id="${escapeHtml(k.id)}" aria-label="Ubah ${escapeHtml(k.nama)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
        <button type="button" class="btn-icon danger" data-action="delete-kelas" data-id="${escapeHtml(k.id)}" aria-label="Hapus ${escapeHtml(k.nama)}"><i class="bi bi-trash" aria-hidden="true"></i></button>
      </div></td></tr>`).join('')}</tbody></table></div>
    <div class="table-foot"><span>Menampilkan ${start + 1}–${start + view.length} dari ${rows.length} kelas</span>
      <nav aria-label="Halaman tabel kelas"><ul class="pagination pagination-sm mb-0">
        <li class="page-item ${state.kelasPage === 1 ? 'disabled' : ''}"><button class="page-link" type="button" data-action="kelas-page" data-page="${state.kelasPage - 1}">Sebelumnya</button></li>
        <li class="page-item active" aria-current="page"><span class="page-link">${state.kelasPage}</span></li>
        <li class="page-item ${state.kelasPage === pages ? 'disabled' : ''}"><button class="page-link" type="button" data-action="kelas-page" data-page="${state.kelasPage + 1}">Berikutnya</button></li>
      </ul></nav></div></div>`;
  loadKelasDetail();
}

function loadKelasDetail() {
  const k = state.km.kelas.find(x => x.id === state.selectedKelas);
  if (!k) return;
  showLoading('kelasDetail', 'list', 5);
  callApi('getSiswaKelas', { idKelas: k.id }).then(rows => renderKelasDetail(k, rows)).catch(err => handleLoadError('kelasDetail', err, loadKelasDetail));
}

function renderKelasDetail(k, rows) {
  state.siswaKelas = rows || [];
  const box = el('kelasDetail'); box.removeAttribute('aria-busy');
  const head = `<div class="panel-head mb-0"><div><h2 class="section-title">${escapeHtml(k.nama)}</h2>
      <p class="panel-sub">${escapeHtml(k.namaMapel || '')} • ${formatAngka(state.siswaKelas.filter(s => s.aktif !== false).length)} siswa aktif${state.siswaKelas.some(s => s.aktif === false) ? ' · ' + state.siswaKelas.filter(s => s.aktif === false).length + ' nonaktif' : ''}</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="add-siswa"><i class="bi bi-person-plus" aria-hidden="true"></i> Tambah siswa</button></div>`;
  const importBtn = `<button type="button" class="btn btn-primary w-100" data-action="impor-siswa"><i class="bi bi-file-earmark-arrow-up" aria-hidden="true"></i> Impor siswa dari Excel</button>`;
  if (!state.siswaKelas.length) {
    box.innerHTML = head + `<div id="kelasDetailEmpty" class="my-3"></div>` + importBtn;
    return showState('kelasDetailEmpty', 'empty', { icon: 'bi-people', title: 'Belum ada siswa', text: 'Impor daftar siswa dari Excel atau tambahkan satu per satu.' });
  }
  const urut = [...state.siswaKelas].sort((a, b) => (a.aktif === false) - (b.aktif === false));
  const aksi = (s, act, ikon, label, tip, kelas = '') => `<button type="button" class="btn-icon btn-aksi${kelas}" data-action="${act}" data-id="${escapeHtml(s.id)}" data-tip="${tip}" aria-label="${tip} · ${escapeHtml(s.nama)}"><i class="bi ${ikon}" aria-hidden="true"></i><span class="aksi-lbl">${label}</span></button>`;
  box.innerHTML = head + `<p class="aksi-legenda"><span><i class="bi bi-heart" aria-hidden="true"></i> Penilaian khusus (ABK)</span><span><i class="bi bi-sticky" aria-hidden="true"></i> Catatan khusus</span><span><i class="bi bi-pencil" aria-hidden="true"></i> Ubah nama/NISN</span><span><i class="bi bi-person-dash" aria-hidden="true"></i> Nonaktifkan</span><span><i class="bi bi-trash" aria-hidden="true"></i> Hapus</span></p>
    <div class="mini-table"><div class="mini-scroll"><table class="table mb-0 tbl-siswa">
    <thead><tr><th class="th-upper no-col">No</th><th class="th-upper">Nama</th><th class="th-upper">NISN</th><th class="th-upper">Keterangan</th><th class="th-upper text-end">Aksi</th></tr></thead>
    <tbody>${urut.map((s, i) => `<tr class="${s.aktif === false ? 'is-nonaktif' : ''}"><td class="no-col">${String(i + 1).padStart(2, '0')}</td>
      <td class="cell-nama"><span class="cell-main fw-normal">${escapeHtml(s.nama)}</span></td>
      <td class="cell-nisn">${s.nisn ? escapeHtml(s.nisn) : '<span class="text-muted">–</span>'}</td>
      <td class="cell-ket">${s.aktif === false ? `<span class="cell-sub"><span class="badge-st neutral">Nonaktif</span> ${escapeHtml(s.alasanNonaktif || '')}${s.tglNonaktif ? ' · ' + formatTglPendek(s.tglNonaktif) : ''}</span>` : ''}
        ${s.kkmKhusus != null ? `<span class="cell-sub"><span class="badge-st i badge-abk"><i class="bi bi-heart" aria-hidden="true"></i>Penilaian khusus · KKM ${formatAngka(s.kkmKhusus)}</span></span>` : ''}
        ${s.catatan ? `<span class="cell-sub note-line"><i class="bi bi-sticky" aria-hidden="true"></i> ${escapeHtml(s.catatan)}</span>` : ''}
        ${s.aktif !== false && s.kkmKhusus == null && !s.catatan ? '<span class="text-muted">–</span>' : ''}</td>
      <td class="text-end cell-aksi"><div class="row-actions">
        ${aksi(s, 'abk-siswa', 'bi-heart', 'ABK', 'Penilaian khusus (ABK)', s.kkmKhusus != null ? ' has-abk' : '')}
        ${aksi(s, 'catatan-siswa', 'bi-sticky', 'Catatan', 'Catatan khusus', s.catatan ? ' has-note' : '')}
        ${aksi(s, 'edit-siswa', 'bi-pencil', 'Ubah', 'Ubah nama/NISN')}
        ${aksi(s, 'status-siswa', s.aktif === false ? 'bi-person-check' : 'bi-person-dash', s.aktif === false ? 'Aktifkan' : 'Nonaktif', s.aktif === false ? 'Aktifkan lagi' : 'Nonaktifkan (pindah/keluar)')}
        ${aksi(s, 'delete-siswa', 'bi-trash', 'Hapus', 'Hapus siswa', ' danger')}</div></td></tr>`).join('')}
    </tbody></table></div></div>` + importBtn;
}

function renderMapelList() {
  const box = el('listMapel'); box.removeAttribute('aria-busy');
  const rows = state.km.mapel;
  if (!rows.length) return showState('listMapel', 'empty', { icon: 'bi-book', title: 'Belum ada mata pelajaran', text: 'Tambahkan mata pelajaran yang Bapak/Ibu ampu, misalnya Matematika.', actionLabel: 'Tambah mapel', onAction: () => openMapelForm() });
  box.innerHTML = `<div class="row g-3">${rows.map(m => `<div class="col-sm-6 col-xl-4"><div class="card mapel-card h-100">
    <span class="lr-icon"><i class="bi bi-book" aria-hidden="true"></i></span>
    <div class="flex-grow-1 min-w-0"><b class="d-block">${escapeHtml(m.nama)}</b><small class="text-muted">${m.jumlahKelas ? 'Dipakai di ' + formatAngka(m.jumlahKelas) + ' kelas' : 'Belum dipakai kelas mana pun'}</small></div>
    <div class="row-actions w-auto">
      <button type="button" class="btn-icon" data-action="edit-mapel" data-id="${escapeHtml(m.id)}" aria-label="Ubah ${escapeHtml(m.nama)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
      <button type="button" class="btn-icon danger" data-action="delete-mapel" data-id="${escapeHtml(m.id)}" aria-label="Hapus ${escapeHtml(m.nama)}"><i class="bi bi-trash" aria-hidden="true"></i></button></div>
  </div></div>`).join('')}</div>`;
}

function renderKmActions() {
  el('kmActions').innerHTML = state.kmTab === 'kelas'
    ? `<button class="btn btn-secondary" type="button" data-action="impor-kelas"><i class="bi bi-file-earmark-arrow-up" aria-hidden="true"></i> Impor Excel</button>
       <button class="btn btn-primary" type="button" data-action="add-kelas"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah kelas</button>`
    : `<button class="btn btn-primary" type="button" data-action="add-mapel"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah mapel</button>`;
}

function openKelasForm(k = null) {
  const mapel = (state.km && state.km.mapel) || [];
  openFormModal({
    title: k ? 'Ubah kelas' : 'Tambah kelas', saveLabel: k ? 'Simpan kelas' : 'Tambah kelas',
    bodyHtml: `<div class="mb-3"><label class="form-label" for="fKelasNama">Nama kelas</label>
        <input class="form-control" id="fKelasNama" required maxlength="40" value="${escapeHtml(k ? k.nama : '')}" placeholder="Contoh: Kelas 8A" data-help="fKelasHelp">
        <div class="form-text" id="fKelasHelp">Tulis seperti yang dipakai di sekolah.</div></div>
      <div><label class="form-label" for="fKelasMapel">Mata pelajaran</label>
        <select class="form-select" id="fKelasMapel" required>${mapel.length ? mapel.map(m => `<option value="${escapeHtml(m.id)}" ${k && k.idMapel === m.id ? 'selected' : ''}>${escapeHtml(m.nama)}</option>`).join('') : '<option value="">Tambah mapel dulu</option>'}</select></div>`,
    onSubmit: async (form, btn, modal) => {
      const nama = form.querySelector('#fKelasNama'), mp = form.querySelector('#fKelasMapel');
      const ok = setFieldError(nama, nama.value.trim() ? '' : 'Nama kelas wajib diisi.') & setFieldError(mp, mp.value ? '' : 'Pilih mata pelajaran.');
      if (!ok) return;
      setBusy(btn, true);
      try {
        await callApi('saveKelas', { id: k ? k.id : null, nama: nama.value.trim(), idMapel: mp.value }, { sesudah: [['getKelasMapel', {}]] });
        modal.hide(); showToast(k ? 'Kelas diperbarui' : 'Kelas ditambahkan', nama.value.trim(), 'success');
        loadKelasMapel();
      } catch (e) { handleWriteError(e, form); } finally { setBusy(btn, false); }
    }
  });
}
function openMapelForm(m = null) {
  openFormModal({
    title: m ? 'Ubah mata pelajaran' : 'Tambah mata pelajaran', saveLabel: m ? 'Simpan mapel' : 'Tambah mapel',
    bodyHtml: `<label class="form-label" for="fMapelNama">Nama mata pelajaran</label>
      <input class="form-control" id="fMapelNama" required maxlength="40" value="${escapeHtml(m ? m.nama : '')}" placeholder="Contoh: Informatika">`,
    onSubmit: async (form, btn, modal) => {
      const nama = form.querySelector('#fMapelNama');
      if (!setFieldError(nama, nama.value.trim() ? '' : 'Nama mata pelajaran wajib diisi.')) return;
      setBusy(btn, true);
      try {
        await callApi('saveMapel', { id: m ? m.id : null, nama: nama.value.trim() }, { sesudah: [['getKelasMapel', {}]] });
        modal.hide(); showToast(m ? 'Mapel diperbarui' : 'Mapel ditambahkan', nama.value.trim(), 'success'); loadKelasMapel();
      } catch (e) { handleWriteError(e, form); } finally { setBusy(btn, false); }
    }
  });
}
function openSiswaForm(s = null) {
  const k = state.km.kelas.find(x => x.id === state.selectedKelas);
  openFormModal({
    title: s ? 'Ubah siswa' : 'Tambah siswa ke ' + (k ? k.nama : 'kelas'), saveLabel: s ? 'Simpan siswa' : 'Tambah siswa',
    bodyHtml: `<div class="mb-3"><label class="form-label" for="fSiswaNama">Nama lengkap</label>
        <input class="form-control" id="fSiswaNama" required maxlength="80" value="${escapeHtml(s ? s.nama : '')}"></div>
      <div><label class="form-label" for="fSiswaNisn">NISN</label>
        <input class="form-control" id="fSiswaNisn" inputmode="numeric" maxlength="10" value="${escapeHtml(s ? s.nisn || '' : '')}" data-help="fNisnHelp">
        <div class="form-text" id="fNisnHelp">10 angka. Boleh dikosongkan.</div></div>`,
    onSubmit: async (form, btn, modal) => {
      const nama = form.querySelector('#fSiswaNama'), nisn = form.querySelector('#fSiswaNisn');
      const ok = setFieldError(nama, nama.value.trim() ? '' : 'Nama siswa wajib diisi.') & setFieldError(nisn, !nisn.value || /^\d{10}$/.test(nisn.value) ? '' : 'NISN harus 10 angka.');
      if (!ok) return;
      setBusy(btn, true);
      try {
        await callApi('saveSiswa', { id: s ? s.id : null, idKelas: state.selectedKelas, nama: nama.value.trim(), nisn: nisn.value.trim() }, { sesudah: [['getKelasMapel', {}], ['getSiswaKelas', { idKelas: state.selectedKelas }]] });
        modal.hide(); showToast(s ? 'Siswa diperbarui' : 'Siswa ditambahkan', nama.value.trim(), 'success'); loadKelasMapel();
      } catch (e) { handleWriteError(e, form); } finally { setBusy(btn, false); }
    }
  });
}
async function deleteKelas(k) {
  const ok = await confirmDialog({ title: `Hapus ${k.nama}?`, message: `Data absensi, keaktifan, dan nilai ${formatAngka(k.jumlahSiswa)} siswa di kelas ini ikut terhapus dan tidak bisa dikembalikan.`, confirmLabel: 'Hapus kelas' });
  if (!ok) return;
  try { await callApi('deleteKelas', { id: k.id }, { sesudah: [['getKelasMapel', {}]] }); showToast('Kelas dihapus', k.nama, 'success'); state.selectedKelas = null; loadKelasMapel(); }
  catch (e) { handleWriteError(e); }
}
async function deleteMapel(m) {
  const ok = await confirmDialog({ title: `Hapus ${m.nama}?`, message: m.jumlahKelas ? `Mapel ini masih dipakai ${m.jumlahKelas} kelas. Pindahkan kelasnya ke mapel lain dulu.` : 'Mapel dihapus dari daftar. Tindakan ini tidak bisa dibatalkan.', confirmLabel: 'Hapus mapel' });
  if (!ok) return;
  try { await callApi('deleteMapel', { id: m.id }, { sesudah: [['getKelasMapel', {}]] }); showToast('Mapel dihapus', m.nama, 'success'); loadKelasMapel(); }
  catch (e) { handleWriteError(e); }
}
async function deleteSiswa(s) {
  const ok = await confirmDialog({ title: `Hapus ${s.nama} permanen?`, message: 'Riwayat absensi, keaktifan, dan nilai siswa ini ikut terhapus dan tidak bisa dikembalikan. Untuk siswa pindah atau keluar, pakai tombol Nonaktifkan agar riwayatnya tetap ada di rekap.', confirmLabel: 'Hapus permanen' });
  if (!ok) return;
  try { await callApi('deleteSiswa', { id: s.id }, { sesudah: [['getKelasMapel', {}], ['getSiswaKelas', { idKelas: state.selectedKelas }]] }); showToast('Siswa dihapus', s.nama, 'success'); loadKelasMapel(); }
  catch (e) { handleWriteError(e); }
}

/** Impor Excel: pilih berkas → previewImpor (cek di server) → simpanImpor. idKelas null = impor kelas + siswa. */
function openImporForm(idKelas) {
  const k = idKelas && state.km.kelas.find(x => x.id === idKelas);
  let token = null;
  const modal = openFormModal({
    title: k ? 'Impor siswa ke ' + k.nama : 'Impor kelas dan siswa dari Excel', saveLabel: 'Simpan data',
    bodyHtml: `<p class="text-muted small mb-3">Unggah berkas .xlsx atau .csv. Kolom yang dibaca: <b>NISN</b>, <b>Nama</b>${k ? '' : ', <b>Kelas</b>'}. Data diperiksa dulu sebelum disimpan.</p>
      <label class="dropzone" id="impDrop"><i class="bi bi-cloud-arrow-up" aria-hidden="true"></i>
        <span>Seret &amp; lepas berkas Excel di sini, atau <span class="text-link">pilih berkas</span></span>
        <small>Maksimal 5 MB (.xlsx, .xls, .csv)</small>
        <input type="file" id="impFile" accept=".xlsx,.xls,.csv"></label>
      <div id="impResult" class="mt-3" aria-live="polite"></div>`,
    onSubmit: async (form, btn, m) => {
      if (!token) return showToast('Pilih berkas dulu', 'Data akan diperiksa sebelum disimpan.', 'warning');
      setBusy(btn, true);
      try {
        const r = await callApi('simpanImpor', { token }, { sesudah: [['getKelasMapel', {}]] });
        m.hide(); showToast(`${formatAngka(r.jumlahSiswa)} siswa diimpor`, r.jumlahKelasBaru ? r.jumlahKelasBaru + ' kelas baru dibuat' : '', 'success');
        loadKelasMapel();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  const save = el('formModalSave'); save.disabled = true;
  const drop = el('impDrop'), input = el('impFile');
  const handle = file => {
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return showState('impResult', 'error', { title: 'Format berkas tidak didukung', text: 'Gunakan berkas .xlsx, .xls, atau .csv.' });
    if (file.size > 5 * 1024 * 1024) return showState('impResult', 'error', { title: 'Berkas terlalu besar', text: 'Ukuran maksimal 5 MB. Pisahkan menjadi beberapa berkas.' });
    showLoading('impResult', 'table', 3); save.disabled = true; token = null;
    const reader = new FileReader();
    reader.onload = () => {
      callApi('previewImpor', { idKelas: idKelas || null, namaBerkas: file.name, mimeType: file.type || 'application/octet-stream', base64: String(reader.result).split(',')[1] })
        .then(r => {
          token = r.token;
          const box = el('impResult'); box.removeAttribute('aria-busy');
          box.innerHTML = `<p class="small mb-2"><b>${escapeHtml(file.name)}</b> · <span class="ok">${r.jumlahValid} siap diimpor</span>${r.jumlahGagal ? ` · <span class="bad">${r.jumlahGagal} baris salah, tidak ikut disimpan</span>` : ''}</p>
            <div class="table-card import-preview"><div class="table-responsive"><table class="table mb-0">
            <thead><tr><th class="th-upper">Baris</th><th class="th-upper">NISN</th><th class="th-upper">Nama siswa</th>${idKelas ? '' : '<th class="th-upper">Kelas</th>'}<th class="th-upper">Status</th></tr></thead>
            <tbody>${r.rows.map(x => `<tr class="${x.valid ? '' : 'row-bad'}"><td data-label="Baris">${x.baris}</td>
              <td data-label="NISN" class="${x.valid ? '' : 'bad'}">${escapeHtml(x.nisn || '–')}</td><td data-label="Nama" class="cell-title"><span class="cell-main fw-normal">${escapeHtml(x.nama)}</span></td>
              ${idKelas ? '' : `<td data-label="Kelas">${escapeHtml(x.kelas || '–')}</td>`}
              <td data-label="Status" class="${x.valid ? 'ok' : 'bad'}"><i class="bi ${x.valid ? 'bi-check-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i> ${escapeHtml(x.pesan)}</td></tr>`).join('')}</tbody></table></div></div>`;
          save.disabled = !r.jumlahValid;
          save.textContent = r.jumlahValid ? `Simpan ${r.jumlahValid} siswa` : 'Simpan data';
        })
        .catch(err => handleLoadError('impResult', err, () => handle(file)));
    };
    reader.onerror = () => showState('impResult', 'error', { title: 'Berkas tidak bisa dibaca', text: 'Coba simpan ulang berkas di Excel lalu unggah lagi.' });
    reader.readAsDataURL(file);
  };
  input.onchange = () => handle(input.files[0]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('is-over'); handle(e.dataTransfer.files[0]); };
  return modal;
}

/** Galat aksi tulis: tanpa izin, validasi, konflik, atau server. Isian form tidak dikosongkan. */
function handleWriteError(e, form) {
  if (e.code === 'FORBIDDEN') return showToast('Tidak punya akses', e.message, 'warning');
  if (e.code === 'VALIDATION' || e.code === 'CONFLICT') return showToast('Belum bisa disimpan', e.message, 'warning');
  showToast('Gagal menyimpan', (e.message || '') + ' Isian Bapak/Ibu tetap ada, silakan coba lagi.', 'danger');
}

/* ══════════ W-03 ABSENSI HARIAN ══════════ */
function loadAbsensi() {
  loadWithPick('abs', 'tableAbsensi', 'table', () => {
    clearBulk(); setSaveChip('absSave', 'none');
    if (el('tableAbsensi').dataset.loaded) showLoading('tableAbsensi', 'table', 6);
    el('absSummary').innerHTML = '';
    return callApi('getAbsensi', absKey()).then(renderAbsensi).then(() => { tandaiCatatan('tableAbsensi'); loadJurnal(); });
  }).then(() => { if (el('tableAbsensi').querySelector('.state-box')) { el('absSummary').innerHTML = ''; el('jurnalBox').innerHTML = ''; } });
}
const absKey = () => ({ idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, tanggal: el('absTanggal').value || isoToday() });

function renderAbsensi(data) {
  const box = el('tableAbsensi'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  state.absensi.siswa = ((data && data.siswa) || []).map(s => ({ ...s, status: s.status || 'H' }));
  state.absensi.saved = !!(data && data.tersimpan);
  state.absensi.kunci = absKey();
  state.absensi.selected = new Set();
  _absJumlahLama = null;
  if (!state.absensi.siswa.length) {
    el('absSummary').innerHTML = '';
    return showState('tableAbsensi', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini', text: 'Impor daftar siswa dari Excel di menu Kelas & Mapel.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  }
  setSaveChip('absSave', state.absensi.saved ? 'ok' : 'dirty', state.absensi.saved ? null : () => saveAbsensiNow());
  box.innerHTML = `<label class="abs-pilih-hp" for="absAllHp"><input class="form-check-input" type="checkbox" id="absAllHp">
      <span><b>Pilih semua siswa</b> (${state.absensi.siswa.length})</span><small>lalu ketuk H/S/I/A di bilah bawah</small></label>
    <div class="table-card"><div class="table-responsive"><table class="table table-hover">
    <thead><tr><th class="chk-col"><label class="chk-hit"><input class="form-check-input" type="checkbox" id="absAll" aria-label="Pilih semua siswa"></label></th>
      <th class="no-col">No</th><th>Nama Siswa</th><th class="text-end">Status Kehadiran</th></tr></thead>
    <tbody>${state.absensi.siswa.map((s, i) => `<tr data-id="${escapeHtml(s.id)}">
      <td class="chk-col" data-label="Pilih"><label class="chk-hit"><input class="form-check-input" type="checkbox" data-absel="${escapeHtml(s.id)}" aria-label="Pilih ${escapeHtml(s.nama)}"></label></td>
      <td class="no-col">${i + 1}</td>
      <td class="cell-title" data-label="Nama"><span class="cell-main fw-normal">${escapeHtml(s.nama)}</span></td>
      <td class="td-seg" data-label=""><div class="seg" role="group" aria-label="Status kehadiran ${escapeHtml(s.nama)}">${segButtons(s)}</div></td></tr>`).join('')}
    </tbody></table></div></div>`;
  renderAbsSummary();
}
const segButtons = s => ['H', 'S', 'I', 'A'].map(k => `<button type="button" class="seg-btn ${k.toLowerCase()}" data-action="set-status" data-id="${escapeHtml(s.id)}" data-status="${k}" aria-pressed="${s.status === k}" aria-label="${STATUS_NAMA[k]}" title="${STATUS_NAMA[k]}">${k}</button>`).join('');

let _absJumlahLama = null;
function renderAbsSummary() {
  const c = { H: 0, S: 0, I: 0, A: 0 };
  state.absensi.siswa.forEach(s => c[s.status]++);
  const lama = _absJumlahLama; _absJumlahLama = c;
  el('absSummary').innerHTML = ['H', 'S', 'I', 'A'].map(k => `<div class="sum-tile ${k.toLowerCase()}"><span class="sum-dot" aria-hidden="true">${k}</span><span class="sum-txt"><b class="${lama && lama[k] !== c[k] ? 'count-pop' : ''}">${c[k]}</b><span>${STATUS_NAMA[k]}</span></span></div>`).join('');
}

function setStatus(ids, status) {
  ids.forEach(id => {
    const s = state.absensi.siswa.find(x => x.id === id); if (!s) return;
    s.status = status;
    const row = document.querySelector(`#tableAbsensi tr[data-id="${CSS.escape(id)}"]`);
    if (row) row.querySelectorAll('.seg-btn').forEach(b => b.setAttribute('aria-pressed', b.dataset.status === status));
  });
  renderAbsSummary();
  // tampilan langsung tersimpan di cache layar (kembali ke menu ini = status terbaru), lalu kirim ke server
  Data.isi('getAbsensi', state.absensi.kunci || absKey(), { tersimpan: state.absensi.saved, siswa: state.absensi.siswa.map(x => ({ id: x.id, nama: x.nama, status: x.status })) });
  setSaveChip('absSave', 'busy');
  queueAbsSave();
}
let _absTimer = null;
function queueAbsSave() { clearTimeout(_absTimer); state.absensi.menunggu = true; _absTimer = setTimeout(() => { state.absensi.menunggu = false; saveAbsensiNow(); }, 600); }
/** Kirim simpan yang masih tertunda (dipanggil saat meninggalkan halaman Absensi atau mengganti filter). */
function kirimAbsTertunda() { if (state.absensi.menunggu) { clearTimeout(_absTimer); state.absensi.menunggu = false; saveAbsensiNow(); } }
function saveAbsensiNow() {
  state.absensi.menyimpan = true;
  setSaveChip('absSave', 'busy');
  const kunci = state.absensi.kunci || absKey(), daftar = state.absensi.siswa.map(s => ({ id: s.id, nama: s.nama, status: s.status }));
  const payload = { ...kunci, items: daftar.map(s => ({ idSiswa: s.id, status: s.status })) };
  return callApi('saveAbsensi', payload).then(r => { state.absensi.saved = true; state.absensi.menyimpan = false; setSaveChip('absSave', r && r.__antre ? 'antre' : 'ok'); Data.isi('getAbsensi', kunci, { tersimpan: true, siswa: daftar }); })
    .catch(e => { state.absensi.menyimpan = false; setSaveChip('absSave', 'fail', saveAbsensiNow); if (e.code === 'FORBIDDEN') showToast('Tidak punya akses', e.message, 'warning'); });
}
function updateBulk() {
  const n = state.absensi.selected.size;
  el('bulkCount').textContent = n + ' dipilih';
  el('bulkBar').classList.toggle('show', n > 0);
  ['absAll', 'absAllHp'].forEach(id => { const all = el(id);                     // laptop (kepala tabel) & HP (bilah atas) selalu sama
    if (all) { all.checked = !!n && n === state.absensi.siswa.length; all.indeterminate = n > 0 && n < state.absensi.siswa.length; } });
}
function clearBulk() {
  state.absensi.selected = new Set();
  document.querySelectorAll('[data-absel]').forEach(c => { c.checked = false; });
  updateBulk();
}

/* ══════════ W-04 KEAKTIFAN HARIAN ══════════ */
function loadKeaktifan() {
  loadWithPick('akt', 'tableKeaktifan', 'table', () => {
    setSaveChip('aktSave', 'none');
    if (el('tableKeaktifan').dataset.loaded) showLoading('tableKeaktifan', 'table', 6);
    return callApi('getKeaktifan', aktKey()).then(renderKeaktifan).then(() => tandaiCatatan('tableKeaktifan'));
  });
}
const aktKey = () => ({ idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, tanggal: el('aktTanggal').value || isoToday() });
const poinOf = jenis => jenis === 'Benar' ? state.keaktifan.poinBenar : jenis === 'Salah' ? state.keaktifan.poinSalah : 0;

function renderKeaktifan(data) {
  const box = el('tableKeaktifan'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  state.keaktifan.poinBenar = Number(data.poinBenar ?? 2);
  state.keaktifan.poinSalah = Number(data.poinSalah ?? 1);
  state.keaktifan.terkunci = data.terkunci || '';
  // v1.6.2: setiap siswa boleh maju berkali-kali; "hari" = daftar catatan hari itu (urut dicatat)
  state.keaktifan.siswa = (data.siswa || []).map(s => {
    const hari = Array.isArray(s.hari) ? s.hari.slice() : (s.jenis ? [{ id: 'lama-' + s.id, jenis: s.jenis, poin: poinOf(s.jenis), jam: '' }] : []);
    return { ...s, hari, jenis: hari.length ? hari[hari.length - 1].jenis : '' };
  });
  const pb = state.keaktifan.poinBenar, ps = state.keaktifan.poinSalah;
  el('aktInfo').innerHTML = `Siswa boleh maju berkali-kali: setiap jawaban Benar (+${pb}) dan Salah (+${ps}) dicatat. Poin dapat diubah di <a href="#" data-section="pengaturan">Pengaturan</a>. Total poin dihitung sejak awal semester.`;
  if (!state.keaktifan.siswa.length) {
    return showState('tableKeaktifan', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini', text: 'Impor daftar siswa dari Excel di menu Kelas & Mapel.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  }
  setSaveChip('aktSave', 'ok');
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover tbl-akt">
    <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="text-center">Catat jawaban</th><th>Hari ini</th><th class="num">Total Poin</th></tr></thead>
    <tbody>${state.keaktifan.siswa.map((s, i) => `<tr data-id="${escapeHtml(s.id)}">
      <td class="no-col">${i + 1}</td>
      <td class="cell-title" data-label="Nama"><span class="cell-main fw-normal">${escapeHtml(s.nama)}</span></td>
      <td class="td-tog text-center" data-label=""><div class="tog-pair">${togButtons(s)}</div></td>
      <td class="td-hari" data-label="Hari ini"><div class="akt-hari" data-hari="${escapeHtml(s.id)}">${hariAkt(s)}</div></td>
      <td class="num fw-bold" data-label="Total poin"><span data-total="${escapeHtml(s.id)}">${formatAngka(s.totalPoin)}</span></td></tr>`).join('')}
    </tbody></table></div></div>`;
}
const togButton = (s, jenis) => `<button type="button" class="tog tambah ${jenis.toLowerCase()}" data-action="set-aktif" data-id="${escapeHtml(s.id)}" data-jenis="${jenis}" aria-label="Catat ${jenis} untuk ${escapeHtml(s.nama)}, plus ${poinOf(jenis)} poin"><i class="bi ${jenis === 'Benar' ? 'bi-check-lg' : 'bi-x-lg'}" aria-hidden="true"></i> ${jenis} +${poinOf(jenis)}</button>`;
const togButtons = s => togButton(s, 'Benar') + togButton(s, 'Salah');
/** Isi kolom "Hari ini": urutan jawaban (✓/✗), ringkasan, tombol batalkan terakhir. */
function hariAkt(s) {
  const h = s.hari || [], nb = h.filter(x => x.jenis === 'Benar').length, ns = h.length - nb, id = escapeHtml(s.id), nm = escapeHtml(s.nama);
  if (!h.length) return '<span class="akt-kosong">Belum maju</span>';
  const tampil = h.slice(-8), lebih = h.length - tampil.length;
  return `<button type="button" class="akt-hari-btn" data-action="aktif-riwayat" data-id="${id}" data-tip="Lihat atau hapus catatan hari ini" aria-label="Catatan hari ini ${nm}: ${nb} benar, ${ns} salah. Ketuk untuk melihat atau menghapus.">
      <span class="akt-chips" aria-hidden="true">${lebih ? `<span class="akt-lebih">+${lebih}</span>` : ''}${tampil.map(x => `<span class="akt-chip ${x.jenis === 'Benar' ? 'benar' : 'salah'}${x.tunda ? ' is-tunda' : ''}"><i class="bi ${x.jenis === 'Benar' ? 'bi-check-lg' : 'bi-x-lg'}"></i></span>`).join('')}</span>
      <span class="akt-ringkas">${h.length}× maju · ${nb} benar · ${ns} salah</span></button>
    <button type="button" class="btn-icon akt-undo" data-action="aktif-batal" data-id="${id}" data-tip="Batalkan catatan terakhir" aria-label="Batalkan catatan terakhir ${nm}"><i class="bi bi-arrow-counterclockwise" aria-hidden="true"></i></button>`;
}
const idEntriBaru = () => ((window.crypto && crypto.randomUUID) ? crypto.randomUUID().replace(/-/g, '') : Date.now().toString(36) + Math.random().toString(36).slice(2)).slice(0, 20);
const kunciSama = k => JSON.stringify(k) === JSON.stringify(aktKey());
function simpanCacheAkt(kunci) {
  if (!kunciSama(kunci)) return;
  Data.isi('getKeaktifan', kunci, { poinBenar: state.keaktifan.poinBenar, poinSalah: state.keaktifan.poinSalah, terkunci: state.keaktifan.terkunci,
    siswa: state.keaktifan.siswa.map(x => ({ id: x.id, nama: x.nama, jenis: x.jenis, hari: (x.hari || []).filter(e => !String(e.id).startsWith('lama-')), totalPoin: x.totalPoin })) });
}
/** Simpan berurutan per siswa: catatan & pembatalan untuk siswa yang sama tidak saling mendahului. */
function antreAktif(id, kerja) {
  const r = state.keaktifan.rantai || (state.keaktifan.rantai = {});
  const p = (r[id] || Promise.resolve()).then(kerja, kerja);
  r[id] = p.catch(() => { });
  return p;
}
function mulaiSimpanAkt() { state.keaktifan.menyimpan = (state.keaktifan.menyimpan || 0) + 1; setSaveChip('aktSave', 'busy'); }
function selesaiSimpanAkt(r) { state.keaktifan.menyimpan--; if (!state.keaktifan.menyimpan) setSaveChip('aktSave', r && r.__antre ? 'antre' : 'ok'); }
/** Gabungkan balasan server dengan catatan yang masih menunggu / sedang dibatalkan di layar. */
function gabungAkt(s, r) {
  const hapus = state.keaktifan.dihapus || new Set(), ids = new Set((r.hari || []).map(x => x.id));
  const tunda = (s.hari || []).filter(x => x.tunda && !ids.has(x.id));
  s.hari = (r.hari || []).filter(x => !hapus.has(x.id)).concat(tunda);
  s.totalPoin = Number(r.totalPoin || 0) - (r.hari || []).filter(x => hapus.has(x.id)).reduce((a, x) => a + (x.poin || 0), 0) + tunda.reduce((a, x) => a + (x.poin || 0), 0);
  s.jenis = s.hari.length ? s.hari[s.hari.length - 1].jenis : '';
}
/** v1.6.2: setiap ketukan Benar/Salah MENAMBAH satu catatan (siswa boleh maju berkali-kali). */
function setAktif(id, jenis) {
  const s = state.keaktifan.siswa.find(x => x.id === id); if (!s || (jenis !== 'Benar' && jenis !== 'Salah')) return;
  const kunci = aktKey(), e = { id: 'KA|' + idEntriBaru(), jenis, poin: poinOf(jenis), jam: jamSekarang(), tunda: true };
  s.hari = (s.hari || []).concat(e); s.totalPoin = Number(s.totalPoin || 0) + e.poin; s.jenis = jenis;
  paintAktifRow(s); haptic(8); simpanCacheAkt(kunci); mulaiSimpanAkt();
  antreAktif(id, () => callApi('tambahKeaktifan', { ...kunci, idSiswa: id, jenis, idEntri: e.id.slice(3) }))
    .then(r => {
      selesaiSimpanAkt(r);
      if (r && r.__antre) e.antre = true; else if (r && r.hari) { e.tunda = false; gabungAkt(s, r); }
      if (kunciSama(kunci)) { paintAktifRow(s); simpanCacheAkt(kunci); }
    })
    .catch(err => {
      state.keaktifan.menyimpan--;
      if ((s.hari || []).some(x => x.id === e.id)) { s.hari = s.hari.filter(x => x.id !== e.id); s.totalPoin = Number(s.totalPoin || 0) - e.poin; }
      s.jenis = (s.hari || []).length ? s.hari[s.hari.length - 1].jenis : '';
      if (kunciSama(kunci)) { paintAktifRow(s); simpanCacheAkt(kunci); setSaveChip('aktSave', 'fail', () => setAktif(id, jenis)); }
      showToast(err.code === 'FORBIDDEN' ? 'Tidak punya akses' : 'Poin belum tersimpan', err.message, err.code === 'FORBIDDEN' ? 'warning' : 'danger');
    });
}
/** Hapus satu catatan (salah ketuk). Catatan yang masih di antrean HP cukup dibuang dari antrean. */
function hapusAktifEntri(id, idE, sesudah) {
  const s = state.keaktifan.siswa.find(x => x.id === id); if (!s) return;
  const pos = (s.hari || []).findIndex(x => x.id === idE); if (pos < 0) return;
  const e = s.hari[pos], kunci = aktKey();
  const lepas = () => { s.hari = s.hari.filter(x => x.id !== idE); s.totalPoin = Number(s.totalPoin || 0) - (e.poin || 0); s.jenis = s.hari.length ? s.hari[s.hari.length - 1].jenis : ''; paintAktifRow(s); simpanCacheAkt(kunci); if (sesudah) sesudah(); };
  if (e.antre && Outbox.ada('tambahKeaktifan', { idEntri: idE.slice(3) })) {
    Outbox.buang('tambahKeaktifan', { idEntri: idE.slice(3) }); lepas();
    return showToast('Catatan dibatalkan', `${s.nama.split(' ')[0]}: ${e.jenis} dihapus`, 'success');
  }
  if (String(idE).startsWith('lama-')) return showToast('Muat ulang dulu', 'Catatan ini dari versi lama. Muat ulang halaman lalu coba lagi.', 'warning');
  const hapus = state.keaktifan.dihapus || (state.keaktifan.dihapus = new Set());
  hapus.add(idE); lepas(); mulaiSimpanAkt();
  antreAktif(id, () => callApi('hapusKeaktifan', { ...kunci, idSiswa: id, id: idE }))
    .then(r => {
      selesaiSimpanAkt(r); hapus.delete(idE);
      if (r && r.hari) gabungAkt(s, r);
      if (kunciSama(kunci)) { paintAktifRow(s); simpanCacheAkt(kunci); if (sesudah) sesudah(); }
      showToast('Catatan dibatalkan', `${s.nama.split(' ')[0]}: ${e.jenis} −${formatAngka(e.poin)} poin`, 'success');
    })
    .catch(err => {
      state.keaktifan.menyimpan--; hapus.delete(idE);
      s.hari.splice(Math.min(pos, s.hari.length), 0, e); s.totalPoin = Number(s.totalPoin || 0) + (e.poin || 0); s.jenis = s.hari[s.hari.length - 1].jenis;
      if (kunciSama(kunci)) { paintAktifRow(s); simpanCacheAkt(kunci); setSaveChip('aktSave', 'fail'); if (sesudah) sesudah(); }
      showToast('Catatan belum terhapus', err.message, 'danger');
    });
}
function batalAktif(id) {
  const s = state.keaktifan.siswa.find(x => x.id === id); if (!s || !(s.hari || []).length) return;
  hapusAktifEntri(id, s.hari[s.hari.length - 1].id);
}
/** Daftar catatan hari ini untuk satu siswa: jenis, poin, jam, dan tombol hapus per catatan. */
function bukaRiwayatAktif(id) {
  const s = state.keaktifan.siswa.find(x => x.id === id); if (!s) return;
  const isi = () => {
    const h = s.hari || [], nb = h.filter(x => x.jenis === 'Benar').length;
    return h.length ? `<p class="panel-sub mb-2">${h.length}× maju · ${nb} benar · ${h.length - nb} salah · total poin semester ${formatAngka(s.totalPoin)}</p>
      <ol class="akt-riwayat">${h.map((x, i) => `<li><span class="akt-chip ${x.jenis === 'Benar' ? 'benar' : 'salah'}${x.tunda ? ' is-tunda' : ''}" aria-hidden="true"><i class="bi ${x.jenis === 'Benar' ? 'bi-check-lg' : 'bi-x-lg'}"></i></span>
        <span class="ar-teks"><b>${i + 1}. ${x.jenis}</b> +${formatAngka(x.poin)} poin${x.jam ? ` · pukul ${escapeHtml(jamTampil(x.jam))}` : ''}${x.antre ? ' · menunggu sinyal' : x.tunda ? ' · menyimpan…' : ''}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-ar-hapus="${escapeHtml(x.id)}" aria-label="Hapus catatan ${i + 1} (${x.jenis})"><i class="bi bi-trash" aria-hidden="true"></i> Hapus</button></li>`).join('')}</ol>`
      : '<p class="text-muted mb-0">Belum ada catatan hari ini.</p>';
  };
  openFormModal({ title: `Keaktifan hari ini · ${s.nama}`, hideFooter: true, bodyHtml: `<div id="akRiwayat">${isi()}</div>` });
  const pasang = () => { const b = el('akRiwayat'); if (!b) return; b.innerHTML = isi(); b.querySelectorAll('[data-ar-hapus]').forEach(x => x.onclick = () => { x.disabled = true; hapusAktifEntri(id, x.dataset.arHapus, pasang); }); };
  pasang();
}
function paintAktifRow(s) {
  const c = document.querySelector(`#tableKeaktifan [data-hari="${CSS.escape(s.id)}"]`);
  if (c) c.innerHTML = hariAkt(s);
  const t = document.querySelector(`#tableKeaktifan [data-total="${CSS.escape(s.id)}"]`);
  if (t && t.textContent !== formatAngka(s.totalPoin)) { t.textContent = formatAngka(s.totalPoin); pop(t); }
}

/* ══════════ W-05 INPUT NILAI ══════════ */
async function loadNilai(opts = {}) {
  if (state.nilai.dirty && opts.fromFilter) {
    const ok = await confirmDialog({ title: 'Ganti kelas tanpa menyimpan?', message: 'Perubahan nilai yang belum disimpan akan hilang.', confirmLabel: 'Ganti tanpa menyimpan', danger: true });
    if (!ok) { fillFilters('nil'); return; }
  }
  if (opts.fromFilter) readPick('nil');
  loadWithPick('nil', 'tableNilai', 'table', () => {
    setSaveChip('nilSave', 'none'); el('nilActions').hidden = true;
    if (el('tableNilai').dataset.loaded) showLoading('tableNilai', 'table', 6);
    return callApi('getNilai', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }).then(renderNilai).then(() => { tandaiCatatan('tableNilai'); if (state.nilTab === 'remedial') loadRemedial(); });
  });
}

const FIELDS_NILAI = [['tugas', 'Tugas'], ['uts', 'UTS'], ['uas', 'UAS']];
const fmtNilaiInput = v => v == null ? '' : escapeHtml(String(v).replace('.', ','));
const tugasKey = t => `data-tugas="${escapeHtml(t.id)}"`;
/** Tugas yang sudah mulai dinilai (minimal 1 siswa terisi) — hanya ini yang masuk rata-rata. */
// v1.7: isian tugas berupa angka, kosong (belum = 0), atau "S" (susulan karena sakit/izin = tidak dihitung)
const angkaTugas = v => typeof v === 'number' && Number.isFinite(v);
const susulanTugas = v => v === 'S';
function tugasDinilai() { return (state.nilai.tugasList || []).filter(t => state.nilai.siswa.some(x => x.tugasNilai && angkaTugas(x.tugasNilai[t.id]))); }
/** Rata-rata tugas tanpa pembulatan (sama dengan server): susulan tidak dihitung, belum = 0. */
function rataTugasTepat(sw, dinilai) {
  const hit = (dinilai || tugasDinilai()).filter(t => !susulanTugas(sw.tugasNilai[t.id]));
  if (!hit.length) return null;
  return hit.reduce((a, t) => a + (angkaTugas(sw.tugasNilai[t.id]) ? sw.tugasNilai[t.id] : 0), 0) / hit.length;
}
function rataTugasSiswa(sw, dinilai) { const r = rataTugasTepat(sw, dinilai); return r == null ? null : Math.round(r * 100) / 100; }
function tugasBelumSiswa(sw) { return tugasDinilai().filter(t => sw.tugasNilai[t.id] == null); }
function tugasSusulanSiswa(sw) { return tugasDinilai().filter(t => susulanTugas(sw.tugasNilai[t.id])); }
function renderNilai(data) {
  const box = el('tableNilai'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  state.nilai.tugasList = (data.tugasList || []).map(t => ({ ...t }));
  state.nilai.penyesuaian = data.penyesuaian || { poin: 0, alasan: '', riwayat: [] };
  state.nilai.terkunci = data.terkunci || ''; state.nilai.kkmKhusus = data.kkmKhusus || {}; state.nilai.kkm = data.kkm;
  state.nilai.siswa = (data.siswa || []).map(s => ({ ...s, tugasNilai: { ...(s.tugasNilai || {}) } }));
  state.nilai.original = JSON.stringify(state.nilai.siswa);
  state.nilai.dirty = false;
  if (!state.nilai.siswa.length) {
    el('nilActions').hidden = true;
    return showState('tableNilai', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini', text: 'Impor daftar siswa dari Excel di menu Kelas & Mapel.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  }
  el('nilActions').hidden = false;
  setSaveChip('nilSave', 'ok');
  const TL = state.nilai.tugasList, pakaiKolom = TL.length > 0, adj = state.nilai.penyesuaian.poin || 0;
  const tanda = v => (v > 0 ? '+' : '') + formatDesimal(v);
  const kunci = state.nilai.terkunci;
  const alat = `<div class="nilai-alat">
      ${kunci ? `<div class="kunci-banner"><i class="bi bi-lock-fill" aria-hidden="true"></i><span><b>Nilai kelas ini dikunci</b>${kunci !== 'ya' ? ' sejak ' + escapeHtml(String(kunci).slice(0, 16)) : ''}. Tidak bisa diubah sampai kunci dibuka.</span></div>` : ''}
      <div class="nilai-alat-btn">
        <button type="button" class="btn btn-secondary btn-sm" data-action="impor-nilai" ${kunci ? 'disabled' : ''}><i class="bi bi-file-earmark-arrow-up" aria-hidden="true"></i> Impor nilai dari Excel</button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="riwayat-nilai"><i class="bi bi-clock-history" aria-hidden="true"></i> Riwayat perubahan</button>
        <button type="button" class="btn btn-${kunci ? 'primary' : 'secondary'} btn-sm" data-action="kunci-nilai"><i class="bi ${kunci ? 'bi-unlock' : 'bi-lock'}" aria-hidden="true"></i> ${kunci ? 'Buka kunci' : 'Kunci nilai'}</button></div></div>`;
  const bar = alat + `<div class="tile nilai-bar${kunci ? ' is-terkunci' : ''}">
    <div class="nb-sec"><div class="nb-head"><div><h3 class="section-title">Kolom tugas</h3>
      <p class="panel-sub">${pakaiKolom ? `${TL.length} tugas · nilai tugas = rata-rata tugas yang sudah dinilai · belum dikumpulkan dihitung 0 · ketik <b>S</b> untuk susulan (sakit/izin), tidak dihitung` : 'Belum ada kolom tugas. Nilai tugas diisi satu kolom seperti biasa.'}</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="add-tugas"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah tugas</button></div>
      ${pakaiKolom ? `<div class="tugas-chips">${TL.map(t => `<button type="button" class="tugas-chip" data-action="lihat-tugas" data-id="${escapeHtml(t.id)}" aria-label="${escapeHtml(t.kode + ' ' + t.judul)}: lihat catatan dan siswa yang belum mengumpulkan">
        <b>${escapeHtml(t.kode)}</b><span>${escapeHtml(t.judul)}</span>${t.kodeTP ? `<em class="tp-tag" title="Tujuan pembelajaran">TP ${escapeHtml(t.kodeTP)}</em>` : ''}<small data-terisi="${escapeHtml(t.id)}"></small></button>`).join('')}</div>` : ''}</div>
    <div class="nb-sec nb-adj">${kelasContoh() ? '' : `<div><h3 class="section-title">Rumus nilai kelas</h3>
      <p class="panel-sub">${ringkasRumus(data.rumus)}</p></div>
      <button type="button" class="btn btn-${data.rumus && !data.rumus.dipilih ? 'primary' : 'secondary'} btn-sm" data-action="rumus-kelas"><i class="bi bi-sliders2" aria-hidden="true"></i> ${data.rumus && !data.rumus.dipilih ? 'Pilih tipe kelas' : 'Atur rumus'}</button>
      <div class="w-100"></div>`}<div><h3 class="section-title">Penyesuaian kelas</h3>
      <p class="panel-sub">${adj ? (() => { const ef = state.nilai.penyesuaian.efektif ?? adj;
        return `<b class="adj-val ${ef > 0 ? 'up' : ef < 0 ? 'down' : ''}">${tanda(ef)} poin</b> ke nilai asli semua siswa · ${escapeHtml(state.nilai.penyesuaian.alasan || '')}`
          + (ef !== adj ? `<span class="adj-batas"><i class="bi bi-info-circle" aria-hidden="true"></i> Diminta ${tanda(adj)}, berlaku ${tanda(ef)} untuk semua siswa agar nilai tertinggi tepat ${adj > 0 ? '100' : '0'}.</span>` : ''); })()
        : 'Belum ada. Naik atau turun selalu berlaku sama untuk semua siswa.'}</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="penyesuaian"><i class="bi bi-sliders" aria-hidden="true"></i> ${adj ? 'Ubah' : 'Naikkan / turunkan semua'}</button></div></div>`;
  const kolomTugas = pakaiKolom
    ? TL.map(t => `<th class="text-center th-tugas" title="${escapeHtml(t.judul)}">${escapeHtml(t.kode)}</th>`).join('') + '<th class="text-center">Rata tugas</th>'
    : '<th class="text-center">Tugas</th>';
  state.nilai.bobot = data.bobot || null; state.nilai.tpList = data.tpList || []; state.nilai.tingkat = data.tingkat || '';
  state.nilai.rumus = data.rumus || null; state.nilai.pertemuan = data.pertemuan || 0; state.nilai.naikKkm = data.naikKkm !== false;
  state.nilai.asal = { terkunci: data.terkunci, kkm: data.kkm, kkmKhusus: data.kkmKhusus, bobot: data.bobot, tpList: data.tpList, tingkat: data.tingkat, modeKatrol: data.modeKatrol,
    rumus: data.rumus, pertemuan: data.pertemuan, urutan: data.urutan, naikKkm: data.naikKkm };
  box.innerHTML = bar + `<div class="nil-ringkas" id="nilRingkas"></div><div id="nilUrutan"></div><div class="table-card${kunci ? ' is-terkunci' : ''}"><div class="table-responsive"><table class="table tbl-nilai has-hasil${pakaiKolom ? ' has-tugas' : ''}">
    <thead><tr><th class="no-col">No</th><th>Nama Siswa</th>${kolomTugas}<th class="text-center">UTS</th><th class="text-center">UAS</th>${kolomHasilNilai()}</tr></thead>
    <tbody>${state.nilai.siswa.map((s, i) => `<tr data-id="${escapeHtml(s.id)}"><td class="no-col">${i + 1}</td>
      <td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}${state.nilai.kkmKhusus[s.id] != null ? ` <span class="badge-st i badge-abk" title="Penilaian khusus">KKM ${formatAngka(state.nilai.kkmKhusus[s.id])}</span>` : ''}</span>${pakaiKolom ? `<button type="button" class="belum-btn" data-action="tugas-belum" data-id="${escapeHtml(s.id)}" data-belum="${escapeHtml(s.id)}" hidden></button>` : ''}</td>
      ${pakaiKolom ? TL.map(t => `<td data-label="${escapeHtml(t.kode)}"><div><input class="form-control score-input" data-tugas="${escapeHtml(t.id)}" data-id="${escapeHtml(s.id)}"
          inputmode="decimal" autocomplete="off" value="${fmtNilaiInput(s.tugasNilai[t.id])}" aria-label="${escapeHtml(t.kode + ' ' + t.judul)} ${escapeHtml(s.nama)}"></div></td>`).join('')
        + `<td data-label="Rata tugas" class="text-center"><span class="rata-tugas" data-rata="${escapeHtml(s.id)}"></span></td>`
        : `<td data-label="Tugas"><div><input class="form-control score-input" id="n-${escapeHtml(s.id)}-tugas" data-nilai="tugas" data-id="${escapeHtml(s.id)}" inputmode="decimal" autocomplete="off" value="${fmtNilaiInput(s.tugas)}" aria-label="Tugas ${escapeHtml(s.nama)}"></div></td>`}
      ${[['uts', 'UTS'], ['uas', 'UAS']].map(f => `<td data-label="${f[1]}"><div><input class="form-control score-input" id="n-${escapeHtml(s.id)}-${f[0]}" data-nilai="${f[0]}" data-id="${escapeHtml(s.id)}"
        inputmode="decimal" autocomplete="off" value="${fmtNilaiInput(s[f[0]])}" aria-label="${f[1]} ${escapeHtml(s.nama)}"></div></td>`).join('')}${selHasilNilai(s)}</tr>`).join('')}
    </tbody></table></div></div>`;
  segarkanTugasUI();
  if (kunci) { box.querySelectorAll('.table-card input, .nilai-bar button').forEach(i => { i.disabled = true; }); el('nilActions').hidden = true; }
  segarkanHasilNilai();                                             // v1.6: status nilai langsung di halaman Nilai
}
/** Hitung ulang rata-rata tugas, jumlah terkumpul per tugas, dan lencana "belum" tanpa menggambar ulang tabel. */
function segarkanTugasUI() {
  if (!(state.nilai.tugasList || []).length) return;
  const din = tugasDinilai(), n = state.nilai.siswa.length;
  state.nilai.siswa.forEach(sw => {
    const r = rataTugasSiswa(sw, din), out = document.querySelector(`[data-rata="${CSS.escape(sw.id)}"]`);
    if (out) out.textContent = r == null ? '–' : formatDesimal(r);
    const b = document.querySelector(`[data-belum="${CSS.escape(sw.id)}"]`), belum = din.filter(t => sw.tugasNilai[t.id] == null);
    if (b) { b.hidden = !belum.length; b.innerHTML = `<i class="bi bi-exclamation-circle" aria-hidden="true"></i> ${belum.length} tugas belum`; b.setAttribute('aria-label', `${sw.nama}: ${belum.length} tugas belum dikumpulkan, lihat daftarnya`); }
  });
  state.nilai.tugasList.forEach(t => {
    const k = state.nilai.siswa.filter(x => angkaTugas(x.tugasNilai[t.id])).length, ss = state.nilai.siswa.filter(x => susulanTugas(x.tugasNilai[t.id])).length, e = document.querySelector(`[data-terisi="${CSS.escape(t.id)}"]`);
    if (e) e.textContent = k ? `${k}/${n} terkumpul${ss ? ` · ${ss} susulan` : ''}` : 'belum dinilai';
  });
}
/** Kembalikan pesan galat atau '' jika valid. Kosong boleh (belum dinilai). */
function cekNilai(v, bolehS) {
  if (v === '') return '';
  if (bolehS && /^s$/i.test(v)) return '';                          // v1.7: S = susulan (sakit/izin)
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? '' : 'Nilai harus 0–100';
}
async function submitNilai() {
  const inputs = [...document.querySelectorAll('#tableNilai [data-nilai]')];
  let firstBad = null;
  inputs.push(...document.querySelectorAll('#tableNilai [data-tugas]'));
  inputs.forEach(inp => { if (!setFieldError(inp, cekNilai(inp.value.trim(), !!inp.dataset.tugas)) && !firstBad) firstBad = inp; });
  if (firstBad) { firstBad.focus(); return showToast('Ada nilai yang belum benar', 'Perbaiki kolom bertanda merah, lalu simpan lagi.', 'warning'); }
  const btn = el('btnSimpanNilai');
  setBusy(btn, true); setSaveChip('nilSave', 'busy');
  const TL = state.nilai.tugasList || [], din = tugasDinilai();
  const items = state.nilai.siswa.map(s => TL.length
    ? { idSiswa: s.id, uts: s.uts, uas: s.uas, tugasNilai: Object.fromEntries(TL.map(t => [t.id, s.tugasNilai[t.id] == null ? null : s.tugasNilai[t.id]])) }
    : { idSiswa: s.id, tugas: s.tugas, uts: s.uts, uas: s.uas });
  if (TL.length) state.nilai.siswa.forEach(s => { s.tugas = rataTugasSiswa(s, din); });
  try {
    const kunciN = { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel };
    const r = await callApi('saveNilai', { ...kunciN, items }, { sesudah: [['getNilai', kunciN]] });
    state.nilai.original = JSON.stringify(state.nilai.siswa); state.nilai.dirty = false;
    if (r && r.__antre) Data.isi('getNilai', kunciN, { ...(state.nilai.asal || {}), siswa: JSON.parse(state.nilai.original), tugasList: state.nilai.tugasList, penyesuaian: state.nilai.penyesuaian });
    if (r && r.__antre) setSaveChip('nilSave', 'antre');
    else { setSaveChip('nilSave', 'ok'); showToast('Nilai disimpan', `${items.length} siswa · nilai akhir dihitung ulang`, 'success'); segarkanHasilSetelahSimpan(); }
  } catch (e) {
    setSaveChip('nilSave', 'fail', submitNilai);   // isian tidak dikosongkan
    handleWriteError(e);
  } finally { setBusy(btn, false); }
}

/* ══════════ W-06 PENGATURAN ══════════ */
function loadSettings() {
  setTab('set', state.setTab);
  if (!el('settingsBody').dataset.loaded) showLoading('settingsBody', 'form', 5);
  callApi('getPengaturan').then(renderSettings).catch(err => handleLoadError('settingsBody', err, loadSettings));
}

function renderSettings(data) {
  state.settings = JSON.parse(JSON.stringify(data));
  state.agenda = data.agenda || []; renderNotif();
  const box = el('settingsBody'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  const g = data.global;
  const num = (id, label, v, extra = '') => `<div class="col-md-4"><label class="form-label" for="${id}">${label}</label><input class="form-control" id="${id}" inputmode="numeric" value="${v ?? ''}" ${extra}></div>`;
  const txt = (id, label, v, ph = '') => `<div class="col-md-4"><label class="form-label" for="${id}">${label}</label><input class="form-control" id="${id}" maxlength="80" value="${escapeHtml(v ?? '')}" placeholder="${escapeHtml(ph)}"></div>`;
  const pct = (id, label, v) => `<div class="col-6 col-md"><label class="form-label" for="${id}">${label}</label><div class="input-suffix"><input class="form-control" id="${id}" data-bobot inputmode="numeric" value="${v ?? ''}"><span aria-hidden="true">%</span></div></div>`;
  box.innerHTML = `
  <div data-tabpane="set-global"><div class="set-card">
    <div class="set-section"><h3>Profil & Semester</h3><p class="panel-sub">Tampil di sidebar, sapaan dashboard, dan laporan.</p>
      <div class="row g-3">${txt('gNamaGuru', 'Nama guru', g.namaGuru)}${txt('gSapaan', 'Sapaan di dashboard', g.sapaan, 'Contoh: Bu Ratna')}${txt('gPeran', 'Keterangan', g.peran, 'Contoh: Guru Matematika')}
        ${txt('gSekolah', 'Nama sekolah', g.namaSekolah)}${txt('gSemNama', 'Nama semester', g.semesterNama, 'Semester Genap 2025/2026')}
        <div class="col-md-4"><label class="form-label" for="gSemMulai">Semester mulai</label><input class="form-control" type="date" id="gSemMulai" value="${escapeHtml(g.semesterMulai || '')}" data-help="gSemHelp"><div class="form-text" id="gSemHelp">Rekap "Semester ini" dan nilai akhir dihitung sejak tanggal ini.</div></div></div></div>
    <div class="set-section"><h3>Penilaian</h3><p class="panel-sub">KKM menentukan status tuntas dari <b>skor asli</b>. Rentang nilai akhir, bobot, dan katrol diatur per kelas di tab <b>Per kelas</b> (tipe Aktif / Pasif).</p>
      <div class="row g-3">${num('gKkm', 'KKM', g.kkm)}</div>
      <div class="form-check form-switch mt-3"><input class="form-check-input" type="checkbox" role="switch" id="gRemedial" ${g.remedialNaikKkm !== false ? 'checked' : ''}>
        <label class="form-check-label" for="gRemedial">Remedial tuntas mengubah status menjadi tuntas</label>
        <div class="form-text">Bila nilai remedial ≥ KKM, status siswa menjadi "Tuntas setelah remidi". Nilai akhir tetap dari pita kelas agar urutan siswa adil.</div></div></div>
    <div class="set-section"><h3>Poin Keaktifan</h3><p class="panel-sub">Poin yang tampil di halaman Keaktifan. Skor keaktifan di nilai akhir dihitung dari jumlah maju (Benar dan Salah sama-sama dihitung).</p>
      <div class="row g-3">${num('gBenar', 'Poin benar', g.poinBenar)}${num('gSalah', 'Poin salah', g.poinSalah)}</div></div>
  </div></div>
  <div data-tabpane="set-kelas" hidden>${(data.perKelas || []).length ? data.perKelas.map(pk => classSetHtml(pk, g)).join('') : '<div id="setKelasEmpty"></div>'}</div>
  <div data-tabpane="set-jadwal" hidden><div id="jadwalBody"></div></div>
  <div data-tabpane="set-agenda" hidden><div id="agendaList"></div></div>
  <div data-tabpane="set-pemeliharaan" hidden><div id="pemeliharaanBody"></div></div>
  <div data-tabpane="set-keamanan" hidden><div id="keamananBody"></div></div>
  <div data-tabpane="set-migrasi" hidden><div id="migrasiBody"></div></div>
  <div class="sticky-actions" id="setActions">
    <button type="button" class="btn btn-secondary" data-action="set-batal">Batal</button>
    <button type="button" class="btn btn-primary" data-action="set-simpan" id="btnSimpanSet">Simpan pengaturan</button></div>`;
  if (!(data.perKelas || []).length) showState('setKelasEmpty', 'empty', { icon: 'bi-mortarboard', title: 'Belum ada kelas', text: 'Pengaturan khusus per kelas muncul setelah kelas ditambahkan.' });
  document.querySelectorAll('#settingsBody [data-rumus-form]').forEach(fr => segarkanRumusForm(fr));
  renderAgendaList(); renderKeamanan(); renderMigrasi();
  setTab('set', state.setTab);
}
function classSetHtml(pk, g) {
  const v = k => pk.nilai && pk.nilai[k] != null ? pk.nilai[k] : '';
  const f = (key, label, val, ph) => `<div class="col-6 col-md-4"><label class="form-label" for="pk-${pk.idKelas}-${key}">${label}</label><input class="form-control" id="pk-${pk.idKelas}-${key}" data-pk="${pk.idKelas}" data-key="${key}" inputmode="numeric" value="${val}" placeholder="${ph}"></div>`;
  return `<div class="class-set" data-kelas="${escapeHtml(pk.idKelas)}">
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-2"><b>${escapeHtml(pk.namaKelas)}</b><span class="rumus-ringkas" data-rumus-ringkas="${escapeHtml(pk.idKelas)}">${ringkasRumus(pk.rumus)}</span></div>
    ${formRumusHtml(pk.rumus || RumusNilai.dasar('aktif'), 'pkr-' + pk.idKelas)}
    <div class="pk-lain"><div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" role="switch" id="pkg-${escapeHtml(pk.idKelas)}" data-pk-global="${escapeHtml(pk.idKelas)}" ${pk.pakaiGlobal ? 'checked' : ''}>
        <label class="form-check-label" for="pkg-${escapeHtml(pk.idKelas)}">KKM dan poin keaktifan sama dengan pengaturan umum</label></div>
      <div class="row g-3 mt-1" ${pk.pakaiGlobal ? 'hidden' : ''} data-pk-fields="${escapeHtml(pk.idKelas)}">
        ${f('kkm', 'KKM kelas ini', v('kkm'), g.kkm)}${f('poinBenar', 'Poin benar', v('poinBenar'), g.poinBenar)}${f('poinSalah', 'Poin salah', v('poinSalah'), g.poinSalah)}
        <div class="col-12 form-text mt-1">Kolom kosong memakai pengaturan umum (angka abu-abu).</div></div></div>
  </div>`;
}
/** Total bobot khusus satu kelas (kolom kosong = global). false bila ada isian dan total ≠ 100. */
function totalBobotKelas(id) {
  const c = document.querySelector(`.class-set[data-kelas="${CSS.escape(id)}"]`); if (!c) return true;
  const ins = [...c.querySelectorAll('[data-pk][data-key^="bobot"]')], ada = ins.some(i => i.value.trim() !== '');
  const tot = ins.reduce((a, i) => a + (i.value.trim() === '' ? Number(i.placeholder) || 0 : Number(i.value) || 0), 0);
  const out = c.querySelector('[data-pk-total]');
  if (out) { out.className = 'pk-total small mb-0 ' + (!ada ? 'text-muted' : tot === 100 ? 'ok' : 'bad'); out.textContent = !ada ? 'Memakai bobot global.' : `Total bobot kelas ini ${tot}%${tot === 100 ? ' ✓' : ' (harus 100%)'}`; }
  return !ada || tot === 100;
}
function updateBobotTotal() {
  const ids = ['bTugas', 'bUts', 'bUas', 'bAktif', 'bAbsen'];
  if (!el('bTugas')) return 0;
  const total = ids.reduce((a, id) => a + (Number(el(id).value) || 0), 0);
  const ok = total === 100;
  el('bobotTotal').className = 'total-bar ' + (ok ? 'ok' : 'bad');
  el('bobotTotal').innerHTML = `<span><i class="bi ${ok ? 'bi-check-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i> <b>Total ${total}%</b></span><span>${ok ? 'Komposisi bobot sudah sesuai' : (total < 100 ? `Kurang ${100 - total}% lagi` : `Lebih ${total - 100}%`)}</span>`;
  return total;
}
function renderAgendaList() {
  const list = (state.settings && state.settings.agenda) || [];
  const box = el('agendaList'); if (!box) return;
  const head = `<div class="d-flex justify-content-end mb-3"><button type="button" class="btn btn-primary" data-action="add-agenda"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah agenda</button></div>`;
  if (!list.length) { box.innerHTML = head + '<div id="agendaEmpty"></div>'; return showState('agendaEmpty', 'empty', { icon: 'bi-calendar', title: 'Belum ada agenda', text: 'Agenda tampil di Dashboard dan pengingat lonceng 7 hari sebelumnya.' }); }
  const sorted = [...list].sort((a, b) => a.tanggal.localeCompare(b.tanggal));
  box.innerHTML = head + `<div class="panel"><ul class="list-rows">${sorted.map(a => `<li>
    <span class="lr-icon"><i class="bi bi-calendar-event" aria-hidden="true"></i></span>
    <div class="lr-main"><b>${escapeHtml(a.judul)}</b><small>${formatTglPanjang(a.tanggal)}${a.keterangan ? ' · ' + escapeHtml(a.keterangan) : ''}</small></div>
    <div class="row-actions w-auto"><button type="button" class="btn-icon" data-action="edit-agenda" data-id="${escapeHtml(a.id)}" aria-label="Ubah agenda ${escapeHtml(a.judul)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
      <button type="button" class="btn-icon danger" data-action="delete-agenda" data-id="${escapeHtml(a.id)}" aria-label="Hapus agenda ${escapeHtml(a.judul)}"><i class="bi bi-trash" aria-hidden="true"></i></button></div></li>`).join('')}</ul></div>`;
}
function openAgendaForm(a = null) {
  openFormModal({
    title: a ? 'Ubah agenda' : 'Tambah agenda', saveLabel: a ? 'Simpan agenda' : 'Tambah agenda',
    bodyHtml: `<div class="mb-3"><label class="form-label" for="fAgJudul">Judul</label><input class="form-control" id="fAgJudul" maxlength="80" value="${escapeHtml(a ? a.judul : '')}" placeholder="Contoh: UTS Matematika Kelas 8A"></div>
      <div class="mb-3"><label class="form-label" for="fAgTgl">Tanggal</label><input class="form-control" type="date" id="fAgTgl" value="${escapeHtml(a ? a.tanggal : '')}"></div>
      <div><label class="form-label" for="fAgKet">Keterangan</label><input class="form-control" id="fAgKet" maxlength="80" value="${escapeHtml(a ? a.keterangan || '' : '')}" placeholder="Opsional"></div>`,
    onSubmit: async (form, btn, modal) => {
      const j = form.querySelector('#fAgJudul'), t = form.querySelector('#fAgTgl'), k = form.querySelector('#fAgKet');
      const ok = setFieldError(j, j.value.trim() ? '' : 'Judul agenda wajib diisi.') & setFieldError(t, t.value ? '' : 'Pilih tanggal agenda.');
      if (!ok) return;
      setBusy(btn, true);
      try {
        await callApi('saveAgenda', { id: a ? a.id : null, judul: j.value.trim(), tanggal: t.value, keterangan: k.value.trim() }, { sesudah: [['getPengaturan', {}]] });
        modal.hide(); showToast(a ? 'Agenda diperbarui' : 'Agenda ditambahkan', j.value.trim(), 'success'); loadSettings();
      } catch (e) { handleWriteError(e, form); } finally { setBusy(btn, false); }
    }
  });
}
function collectSettings() {
  const n = id => el(id).value.trim() === '' ? null : Number(el(id).value);
  const global = { kkm: n('gKkm'), poinBenar: n('gBenar'), poinSalah: n('gSalah'),
    namaGuru: el('gNamaGuru').value.trim(), sapaan: el('gSapaan').value.trim(), peran: el('gPeran').value.trim(), namaSekolah: el('gSekolah').value.trim(),
    semesterNama: el('gSemNama').value.trim(), semesterMulai: el('gSemMulai').value, remedialNaikKkm: el('gRemedial').checked };
  const perKelas = [...document.querySelectorAll('.class-set')].map(c => {
    const id = c.dataset.kelas, nilai = {};
    c.querySelectorAll('[data-pk]').forEach(i => { if (i.value.trim() !== '') nilai[i.dataset.key] = Number(i.value); });
    const o = { idKelas: id, pakaiGlobal: c.querySelector('[data-pk-global]').checked, nilai };
    const fr = c.querySelector('[data-rumus-form]');
    if (fr && fr.dataset.ubah) o.rumus = bacaRumusForm(fr).data;           // v1.7: rumus hanya dikirim bila diubah
    return o;
  });
  return { global, perKelas };
}
function validateSettings() {
  const chk = (id, test, msg) => setFieldError(el(id), test ? '' : msg);
  const v = id => Number(el(id).value), filled = id => el(id).value.trim() !== '' && Number.isFinite(Number(el(id).value));
  let ok = true;
  ok &= chk('gKkm', filled('gKkm') && v('gKkm') > 0 && v('gKkm') <= 100, 'KKM harus 1–100.');
  ok &= chk('gBenar', filled('gBenar') && v('gBenar') >= 0, 'Poin benar minimal 0.');
  ok &= chk('gSalah', filled('gSalah') && v('gSalah') >= 0, 'Poin salah minimal 0.');
  document.querySelectorAll('[data-pk]').forEach(i => { ok &= setFieldError(i, i.value.trim() === '' || (Number(i.value) >= 0 && Number(i.value) <= 100) ? '' : 'Isi 0–100.'); });
  document.querySelectorAll('.class-set [data-rumus-form]').forEach(fr => { if (fr.dataset.ubah && !bacaRumusForm(fr, true).ok) { ok = false; showToast('Rumus kelas belum benar', fr.closest('.class-set').querySelector('b').textContent + ': perbaiki kolom bertanda merah.', 'warning'); } });
  return !!ok;
}
async function saveSettings(btn) {
  if (!validateSettings()) { const bad = document.querySelector('#settingsBody .is-invalid'); if (bad) { const pane = bad.closest('[data-tabpane]'); if (pane) setTab('set', pane.dataset.tabpane.replace('set-', '')); bad.focus(); } return; }
  setBusy(btn, true);
  try {
    const res = await callApi('savePengaturan', collectSettings(), { lengkap: true, sesudah: [['getPengaturan', {}], ['getAllConfig', {}]] });
    const cfg = res.sesudah && res.sesudah[1];
    if (cfg && cfg.ok) { applyConfig(cfg.data); Sesi.simpanBoot(cfg.data); }
    showToast('Pengaturan disimpan', 'Nilai akhir semua kelas dihitung ulang.', 'success');
    const c = collectSettings();
    state.settings.global = c.global;
    state.settings.perKelas = state.settings.perKelas.map(pk => ({ ...pk, ...(c.perKelas.find(x => x.idKelas === pk.idKelas) || {}) }));
    el('settingsBody').dataset.loaded = '1';
  } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
}

/* ══════════ W-07 REKAP & LAPORAN ══════════ */
function rekapParams() {
  const p = { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, rentang: state.rekap.rentang };
  if (p.rentang === 'kustom') { p.dari = el('rekDari').value; p.sampai = el('rekSampai').value; }
  return p;
}
function loadRekap() {
  setTab('rek', state.rekap.tab);
  loadWithPick('rek', 'tableRekap', 'table', () => {
    if (el('tableRekap').dataset.loaded) showLoading('tableRekap', 'table', 6);
    if (!el('rekapCharts').dataset.loaded) el('rekapCharts').innerHTML = `<div class="bento"><div class="lg-8"><div class="sk sk-card" style="height:340px"></div></div><div class="lg-4"><div class="sk sk-card" style="height:340px"></div></div></div>`;
    const p = rekapParams();
    if (p.rentang === 'kustom' && (!p.dari || !p.sampai)) { el('rekapCharts').innerHTML = ''; return showState('tableRekap', 'empty', { icon: 'bi-calendar-range', title: 'Pilih rentang tanggal', text: 'Isi tanggal awal dan akhir untuk rentang kustom.' }); }
    if (!kelasContoh()) Data.prefetch([['getBandingKelas', { idMapel: p.idMapel }]], true);   // ikut batch yang sama dengan getRekap
    return callApi('getRekap', p).then(renderRekap);
  }).then(() => { if (el('tableRekap').querySelector('.state-box.error, .state-box.forbidden')) { state.rekap.data = null; el('rekapCharts').innerHTML = ''; el('rekapExportCount').innerHTML = ''; } });
  updateResetLink();
}

function renderRekap(data) {
  state.rekap.data = data;
  el('tableRekap').dataset.loaded = '1'; el('rekapCharts').dataset.loaded = '1';
  if (!data || !(data.siswa || []).length) {
    state.rekap.data = null;
    el('rekapCharts').innerHTML = ''; el('rekapExportCount').innerHTML = '';
    return showState('tableRekap', 'empty', { icon: 'bi-funnel', title: 'Tidak ada data untuk filter ini', text: 'Coba rentang waktu lain, atau isi absensi dan nilai kelas ini terlebih dahulu.', actionLabel: 'Atur ulang filter', actionIcon: 'bi-arrow-counterclockwise', onAction: resetRekap });
  }
  renderRekapCharts(data);
  renderRekapTable();
}

function renderRekapCharts(d) {
  const tot = { H: 0, S: 0, I: 0, A: 0 };
  d.siswa.forEach(s => ['H', 'S', 'I', 'A'].forEach(k => { tot[k] += Number(s[k] || 0); }));
  const sum = tot.H + tot.S + tot.I + tot.A || 1;
  const pct = k => Math.round(tot[k] / sum * 100);
  const ch = d.perubahanKeaktifan;
  const ct = kelasContoh(), lulus = s => ct ? (s.nilaiAsli >= d.kkm || s.viaRemedial || (s.remedial != null && s.remedial >= d.kkm)) : s.tuntas;
  el('rekapCharts').innerHTML = `<div class="bento">
    <div class="tile lg-8"><div class="panel-head"><div><h2 class="section-title">${ct ? 'Nilai per Siswa' : 'Nilai Akhir per Siswa'}</h2><p class="panel-sub">${ct ? 'Hijau tuntas, biru tuntas setelah remidi, merah remidi' : 'Hijau tuntas, biru tuntas setelah remidi, merah belum tuntas (perlu remedial)'}</p></div><span class="kkm-pill">KKM ${d.kkm}</span></div>
      <div class="chart-box"><canvas id="rekBar" role="img" aria-label="${ct ? 'Nilai' : 'Nilai akhir'} per siswa. ${d.siswa.filter(lulus).length} tuntas, ${d.siswa.filter(s => !lulus(s)).length} ${ct ? 'remidi' : 'perlu remedial'}."></canvas></div></div>
    <div class="tile lg-4"><div class="panel-head"><div><h2 class="section-title">Kehadiran</h2><p class="panel-sub">${formatAngka(d.siswa.length)} siswa dalam rentang ini</p></div></div>
      <div class="donut-wrap"><div class="donut" style="width:150px;height:150px"><canvas id="rekPie" role="img" aria-label="Kehadiran: hadir ${pct('H')}%, sakit ${pct('S')}%, izin ${pct('I')}%, alpa ${pct('A')}%"></canvas>
        <div class="donut-center"><b>${pct('H')}%</b><small>Hadir</small></div></div>
        <ul class="donut-legend" style="min-width:140px">${['H', 'S', 'I', 'A'].map(k => `<li style="--sw: var(--chart-${k.toLowerCase()})"><span class="sw" style="border-radius:50%"></span><span class="lbl">${k} (${STATUS_NAMA[k]})</span><span class="val">${pct(k)}%</span></li>`).join('')}</ul></div></div>
    <div class="tile"><div class="panel-head"><div><h2 class="section-title">Tren Keaktifan per Tanggal</h2><p class="panel-sub">Rata-rata skor keaktifan kelas tiap pertemuan</p></div>${ch != null ? `<span class="trend-pill ${ch < 0 ? 'down' : ''}">${ch > 0 ? '+' : ''}${ch}%</span>` : ''}</div>
      <div class="chart-box" id="rekLineBox"><canvas id="rekLine" role="img" aria-label="Tren rata-rata skor keaktifan per pertemuan"></canvas></div></div></div>`;
  const kkm = d.kkm;
  renderChart('rekBar', () => ({
    type: 'bar',
    data: { labels: d.siswa.map(s => s.nama.split(' ')[0]), datasets: [
      { type: 'line', label: 'KKM', data: d.siswa.map(() => kkm), borderColor: getCssVar('--danger'), borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0, order: 0 },
      { label: ct ? 'Nilai' : 'Nilai akhir', data: d.siswa.map(s => ct ? s.nilaiAsli : s.nilaiAkhir), backgroundColor: d.siswa.map(s => !lulus(s) ? getCssVar('--danger') : s.viaRemedial ? getCssVar('--st-i') : getCssVar('--st-h')), borderRadius: 4, maxBarThickness: 24, order: 1 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: t => t.dataset.label === 'KKM' ? ` KKM ${kkm}` : ` ${d.siswa[t.dataIndex].nama}: ${t.parsed.y} (${lulus(d.siswa[t.dataIndex]) ? 'tuntas' : ct ? 'remidi' : 'perlu remedial'})` } } },
      scales: { y: { min: 0, max: 100, ticks: { stepSize: 25 }, grid: { color: getCssVar('--border-color') } }, x: { grid: { display: false }, ticks: { font: { size: 11 } } } } }
  }));
  renderChart('rekPie', () => donutConfig(['Hadir', 'Sakit', 'Izin', 'Alpa'], [tot.H, tot.S, tot.I, tot.A], ['--chart-h', '--chart-s', '--chart-i', '--chart-a']));
  const tr = d.trenKeaktifan || {};
  if (tr.values && tr.values.length) renderChart('rekLine', () => lineConfig(tr.labels, tr.values, { label: 'Skor keaktifan', min: 0, max: 100 }));
  else showState('rekLineBox', 'empty', { icon: 'bi-graph-up', title: 'Belum ada data keaktifan', text: 'Catat Benar/Salah di Keaktifan Harian.' });
}

/** v1.4.3: kelas contoh dipakai untuk ditunjukkan ke siswa → nilai katrol disembunyikan, hanya Tuntas / Remidi. */
const kelasContoh = () => !!((state.km && state.km.kelas || []).find(k => k.id === state.pick.idKelas) || {}).contoh;
function pilSiswa(s, kkm) {
  if (s.nilaiAsli == null) return '<span class="badge-st neutral">Belum dinilai</span>';
  const lulusRemedi = s.viaRemedial || (s.remedial != null && s.remedial >= kkm);
  if (s.nilaiAsli >= kkm) return '<span class="grade-pill tuntas"><i class="bi bi-check-lg" aria-hidden="true"></i>Tuntas</span>';
  if (lulusRemedi) return '<span class="grade-pill tuntas-remidi"><i class="bi bi-arrow-repeat" aria-hidden="true"></i>Tuntas setelah remidi</span>';
  return '<span class="grade-pill remidi"><i class="bi bi-exclamation-lg" aria-hidden="true"></i>Remidi</span>';
}
function rekapRows() {
  const q = el('rekCari').value.trim().toLowerCase();
  return (state.rekap.data ? state.rekap.data.siswa : []).filter(s => !q || s.nama.toLowerCase().includes(q));
}
function renderRekapTable() {
  if (state.rekap.tab === 'jurnal') return loadRekapJurnal();
  const box = el('tableRekap'); box.removeAttribute('aria-busy');
  if (!state.rekap.data) return;
  const rows = rekapRows(), kkm = state.rekap.data.kkm;
  el('rekapExportCount').innerHTML = `Akan diunduh: <b>${formatAngka(rows.length)} baris</b>`;
  updateResetLink();
  if (!rows.length) return showState('tableRekap', 'empty', { icon: 'bi-search', title: 'Nama tidak ditemukan', text: `Tidak ada siswa dengan nama "${el('rekCari').value.trim()}" di kelas ini.`, actionLabel: 'Hapus pencarian', actionIcon: 'bi-x-lg', onAction: () => { el('rekCari').value = ''; renderRekapTable(); } });
  if (state.rekap.tab === 'hadir') {
    box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
      <thead><tr><th class="no-col">No</th><th>Nama Siswa</th>${['H', 'S', 'I', 'A'].map(k => `<th class="num">${k}</th>`).join('')}<th aria-label="Rincian"></th></tr></thead>
      <tbody>${rows.map((s, i) => {
        const absen = s.absen || [];
        return `<tr><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}</span></td>
        ${['H', 'S', 'I', 'A'].map(k => `<td class="num" data-label="${STATUS_NAMA[k]}">${formatAngka(s[k])}</td>`).join('')}
        <td data-label="">${absen.length ? `<button type="button" class="btn-icon btn-expand ms-auto" data-action="toggle-absen" data-id="${escapeHtml(s.id)}" aria-expanded="false" aria-controls="ab-${escapeHtml(s.id)}" aria-label="Lihat tanggal tidak hadir ${escapeHtml(s.nama)}"><i class="bi bi-chevron-down" aria-hidden="true"></i></button>` : '<span class="text-muted small">Hadir penuh</span>'}</td></tr>
        ${absen.length ? `<tr class="detail-row" id="ab-${escapeHtml(s.id)}" hidden><td colspan="7" data-label=""><div class="absen-list">${absen.map(a => `<span class="badge-st ${a.status.toLowerCase()}"><i class="bi ${STATUS_IKON[a.status]}" aria-hidden="true"></i>${formatTglPendek(a.tanggal)} · ${STATUS_NAMA[a.status]}</span>`).join('')}</div></td></tr>` : ''}`;
      }).join('')}</tbody></table></div></div>`;
  } else if (kelasContoh()) {                                      // tampilan untuk siswa: tanpa nilai katrol
    const dash = v => v == null ? '<span class="text-muted">–</span>' : formatDesimal(v);
    box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
      <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="num">Benar</th><th class="num">Salah</th><th class="num">Skor Keaktifan</th><th class="num">Nilai</th><th class="text-center">Keterangan</th></tr></thead>
      <tbody>${rows.map((s, i) => `<tr><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}</span>
          <button type="button" class="btn btn-secondary btn-sm btn-rapor" data-action="rapor" data-id="${escapeHtml(s.id)}" aria-label="Rapor perkembangan ${escapeHtml(s.nama)}"><i class="bi bi-person-lines-fill" aria-hidden="true"></i> Rapor</button></td>
        <td class="num" data-label="Benar">${formatAngka(s.benar)}</td><td class="num" data-label="Salah">${formatAngka(s.salah)}</td><td class="num" data-label="Skor keaktifan">${dash(s.skorKeaktifan)}</td>
        <td class="num" data-label="Nilai">${dash(s.nilaiAsli)}</td><td class="text-center" data-label="Keterangan">${pilSiswa(s, kkm)}</td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="grade-legend"><span class="badge-st i"><i class="bi bi-easel" aria-hidden="true"></i>Kelas contoh · tampilan untuk siswa</span><span><span class="grade-pill tuntas"><i class="bi bi-check-lg" aria-hidden="true"></i>Tuntas</span> nilai ≥ KKM ${kkm}</span><span><span class="grade-pill tuntas-remidi"><i class="bi bi-arrow-repeat" aria-hidden="true"></i>Tuntas setelah remidi</span> lulus remedial</span><span><span class="grade-pill remidi"><i class="bi bi-exclamation-lg" aria-hidden="true"></i>Remidi</span> nilai di bawah KKM, ikut remedial</span></div>`;
  } else {
    const dash = v => v == null ? '<span class="text-muted">–</span>' : formatDesimal(v);
    box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
      <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="num">Benar</th><th class="num">Salah</th><th class="num">Maju</th><th class="num">Skor Keaktifan</th><th class="num">Skor Kehadiran</th><th class="num">Skor Asli</th><th class="text-center">Nilai Akhir</th></tr></thead>
      <tbody>${rows.map((s, i) => `<tr${s.nonaktif ? ' class="is-nonaktif"' : ''}><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}${s.nonaktif ? ' <span class="badge-st neutral">Nonaktif</span>' : ''}</span>
          <button type="button" class="btn btn-secondary btn-sm btn-rapor" data-action="rapor" data-id="${escapeHtml(s.id)}" aria-label="Rapor perkembangan ${escapeHtml(s.nama)}"><i class="bi bi-person-lines-fill" aria-hidden="true"></i> Rapor</button></td>
        <td class="num" data-label="Benar">${formatAngka(s.benar)}</td><td class="num" data-label="Salah">${formatAngka(s.salah)}</td>
        <td class="num" data-label="Maju">${formatAngka(s.maju ?? (s.benar + s.salah))}</td><td class="num" data-label="Skor keaktifan">${dash(s.skorKeaktifan)}</td>
        <td class="num" data-label="Skor kehadiran">${dash(s.skorAbsensi)}</td><td class="num" data-label="Skor asli">${dash(s.nilaiAsli)}</td>
        <td class="text-center" data-label="Nilai akhir">${s.nilaiAkhir == null ? '<span class="badge-st neutral">Belum dinilai</span>' : `<span class="grade-pill ${s.viaRemedial ? 'tuntas-remidi' : s.tuntas ? 'tuntas' : 'katrol'}" title="${s.viaRemedial ? 'Tuntas setelah remidi (skor asli ' + formatDesimal(s.nilaiAsli) + ')' : s.tuntas ? 'Tuntas' : 'Belum tuntas – perlu remedial'}${s.nilaiKkm ? ' · nilai KKM: tanpa tugas & tidak pernah maju' : ''}"><i class="bi ${s.viaRemedial ? 'bi-arrow-repeat' : s.tuntas ? 'bi-check-lg' : 'bi-exclamation-lg'}" aria-hidden="true"></i>${formatDesimal(s.nilaiAkhir)}${s.nilaiKkm ? ' <small>KKM</small>' : ''}<span class="visually-hidden">, ${s.viaRemedial ? 'tuntas setelah remidi' : s.tuntas ? 'tuntas' : 'belum tuntas, perlu remedial'}</span></span>`}</td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="grade-legend">${(state.rekap.data.penyesuaian || {}).poin ? `<span><span class="grade-pill adj"><i class="bi bi-sliders" aria-hidden="true"></i>${(state.rekap.data.penyesuaian.efektif ?? state.rekap.data.penyesuaian.poin) > 0 ? '+' : ''}${formatDesimal(state.rekap.data.penyesuaian.efektif ?? state.rekap.data.penyesuaian.poin)}</span> penyesuaian kelas sudah termasuk di skor asli semua siswa (${escapeHtml(state.rekap.data.penyesuaian.alasan || '')})</span>` : ''}<span><span class="grade-pill tuntas"><i class="bi bi-check-lg" aria-hidden="true"></i>Tuntas</span> skor asli ≥ KKM ${kkm}</span><span><span class="grade-pill tuntas-remidi"><i class="bi bi-arrow-repeat" aria-hidden="true"></i>Tuntas setelah remidi</span> nilai remedial ≥ KKM</span><span><span class="grade-pill katrol"><i class="bi bi-exclamation-lg" aria-hidden="true"></i>Belum tuntas</span> skor asli di bawah KKM, perlu remedial</span>${state.rekap.data.rumus ? `<span class="rumus-legend"><i class="bi bi-sliders2" aria-hidden="true"></i> ${ringkasRumus(state.rekap.data.rumus)}</span>` : ''}</div>`;
  }
}
function updateResetLink() { el('rekReset').hidden = !(el('rekCari').value.trim() || state.rekap.rentang !== 'semester'); }
function resetRekap() {
  el('rekCari').value = ''; setRentang('semester', true);
}
function setRentang(r, reload) {
  state.rekap.rentang = r;
  document.querySelectorAll('[data-rentang]').forEach(c => c.setAttribute('aria-pressed', c.dataset.rentang === r));
  el('rekKustom').hidden = r !== 'kustom';
  if (reload) loadRekap();
}
async function exportRekap(btn) {
  if (!state.rekap.data) return showToast('Belum ada data untuk diunduh', 'Atur filter sampai tabel berisi data.', 'warning');
  const format = btn.dataset.format, rows = rekapRows().length;
  setBusy(btn, true);
  el('exportText').textContent = `Menyiapkan laporan ${format === 'pdf' ? 'PDF' : 'Excel'}… ${formatAngka(rows)} baris`;
  el('exportPanel').classList.add('show');
  try {
    const r = await callApi('exportRekap', { ...rekapParams(), format, cari: el('rekCari').value.trim(), tab: state.rekap.tab }, { batasMs: 120000 });
    showToast(format === 'pdf' ? 'Laporan PDF siap' : 'Laporan Excel siap', `${r.namaBerkas} · ${formatAngka(r.jumlahBaris)} baris`, 'success');
    unduhBase64(r.base64, r.namaBerkas, r.mimeType);
  } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); el('exportPanel').classList.remove('show'); }
}

/* ---------- Tab umum ---------- */
function setTab(group, pane) {
  document.querySelectorAll(`[data-tab="${group}"]`).forEach(b => b.setAttribute('aria-selected', b.dataset.pane === pane));
  document.querySelectorAll(`[data-tabpane^="${group}-"]`).forEach(p => { p.hidden = p.dataset.tabpane !== group + '-' + pane; });
  if (group === 'km') { state.kmTab = pane; renderKmActions(); }
  if (group === 'set') { state.setTab = pane; const a = el('setActions'); if (a) a.hidden = !['global', 'kelas'].includes(pane); }
  if (group === 'rek') { state.rekap.tab = pane; if (pane === 'jurnal') loadRekapJurnal(); else if (state.rekap.data) renderRekapTable(); }
  if (group === 'nil') { state.nilTab = pane; if (pane === 'remedial' && state.km && state.km.kelas.length) loadRemedial(); }
  if (group === 'set' && pane === 'jadwal') loadJadwalSet();
  if (group === 'set' && pane === 'pemeliharaan') loadPemeliharaan();
}

// ════════════════════════════════════════════════════════
// BAGIAN 7: EVENT GLOBAL
// ════════════════════════════════════════════════════════
const findBy = (list, id) => (list || []).find(r => String(r.id) === String(id));
const ACTIONS = {
  'toggle-sidebar': toggleSidebar,
  'more': () => openMoreSheet(),
  'toggle-theme': toggleDarkMode,
  'keluar': () => keluar(false),
  'keluar-semua': () => keluar(true),
  'pasang-app': pasangAplikasi,
  'migrasi': b => jalankanMigrasi(b),
  'goto-agenda': () => { state.setTab = 'agenda'; navigateTo('pengaturan'); },
  'lihat-siswa': b => { navigateTo('rekap').then(() => { el('rekCari').value = b.dataset.nama; if (state.rekap.data) renderRekapTable(); }); },
  // Kelas & Mapel
  'add-kelas': () => openKelasForm(),
  'edit-kelas': b => openKelasForm(findBy(state.km.kelas, b.dataset.id)),
  'delete-kelas': b => deleteKelas(findBy(state.km.kelas, b.dataset.id)),
  'pilih-kelas': (b, e) => { if (e.target.closest('.row-actions')) return; state.selectedKelas = b.dataset.id; renderKelasTable();
    setTimeout(() => { const d = el('kelasDetail'); if (d) d.scrollIntoView({ behavior: prefersReduced() ? 'auto' : 'smooth', block: 'start' }); }, 350); },
  'kelas-page': b => { state.kelasPage = Number(b.dataset.page); renderKelasTable(); },
  'add-mapel': () => openMapelForm(),
  'edit-mapel': b => openMapelForm(findBy(state.km.mapel, b.dataset.id)),
  'delete-mapel': b => deleteMapel(findBy(state.km.mapel, b.dataset.id)),
  'add-siswa': () => openSiswaForm(),
  'edit-siswa': b => openSiswaForm(findBy(state.siswaKelas, b.dataset.id)),
  'delete-siswa': b => deleteSiswa(findBy(state.siswaKelas, b.dataset.id)),
  'impor-kelas': () => ensurePilihan().then(() => openImporForm(null)),
  'impor-siswa': () => openImporForm(state.selectedKelas),
  // Absensi
  'set-status': b => setStatus([b.dataset.id], b.dataset.status),
  'bulk-status': b => { const ids = [...state.absensi.selected]; setStatus(ids, b.dataset.status); showToast('Status diubah', `${ids.length} siswa menjadi ${STATUS_NAMA[b.dataset.status]}`, 'success'); clearBulk(); },
  'bulk-clear': clearBulk,
  // Keaktifan
  'set-aktif': b => setAktif(b.dataset.id, b.dataset.jenis),
  'aktif-batal': b => batalAktif(b.dataset.id),
  'aktif-riwayat': b => bukaRiwayatAktif(b.dataset.id),
  // Nilai
  'nilai-batal': () => { if (!state.nilai.dirty) return; renderNilai({ ...(state.nilai.asal || {}), siswa: JSON.parse(state.nilai.original), tugasList: state.nilai.tugasList, penyesuaian: state.nilai.penyesuaian }); showToast('Perubahan dibatalkan', 'Nilai kembali seperti terakhir disimpan.', 'info'); },
  // Pengaturan
  'set-simpan': b => saveSettings(b),
  'set-batal': () => { renderSettings(state.settings); showToast('Perubahan dibatalkan', '', 'info'); },
  'rumus-bawaan': () => { el('gRumus').value = ''; el('gRumus').focus(); },
  'add-agenda': () => openAgendaForm(),
  'edit-agenda': b => openAgendaForm(findBy(state.settings.agenda, b.dataset.id)),
  'delete-agenda': async b => {
    const a = findBy(state.settings.agenda, b.dataset.id);
    if (!await confirmDialog({ title: `Hapus agenda "${a.judul}"?`, message: 'Agenda hilang dari Dashboard dan pengingat.', confirmLabel: 'Hapus agenda' })) return;
    try { await callApi('deleteAgenda', { id: a.id }, { sesudah: [['getPengaturan', {}]] }); showToast('Agenda dihapus', a.judul, 'success'); loadSettings(); } catch (e) { handleWriteError(e); }
  },
  // Rekap
  'export': b => exportRekap(b),
  'reset-rekap': resetRekap,
  'toggle-absen': b => { const open = b.getAttribute('aria-expanded') !== 'true'; b.setAttribute('aria-expanded', open); el(b.getAttribute('aria-controls')).hidden = !open; }
};

document.addEventListener('click', e => {
  const nav = e.target.closest('a[data-section]');
  if (nav) { e.preventDefault(); navigateTo(nav.dataset.section); return; }
  const tab = e.target.closest('[data-tab]');
  if (tab) { setTab(tab.dataset.tab, tab.dataset.pane); return; }
  const chip = e.target.closest('[data-rentang]');
  if (chip) { setRentang(chip.dataset.rentang, chip.dataset.rentang !== 'kustom' || (el('rekDari').value && el('rekSampai').value)); updateResetLink(); return; }
  const act = e.target.closest('[data-action]');
  if (act && ACTIONS[act.dataset.action]) { if (act.tagName === 'A') e.preventDefault(); ACTIONS[act.dataset.action](act, e); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeSidebar(); if (state.absensi.selected.size) clearBulk(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-action="pilih-kelas"]')) { e.preventDefault(); ACTIONS['pilih-kelas'](e.target, e); }
  // Absensi: panah kiri/kanan berpindah antar status
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.target.matches('.seg .seg-btn')) {
    const btns = [...e.target.parentElement.children], i = btns.indexOf(e.target);
    const next = btns[(i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length]; next.focus(); next.click();
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.filter === 'absensi') { kirimAbsTertunda(); if (t.id !== 'absTanggal') readPick('abs'); loadAbsensi(); }
  if (t.dataset.filter === 'keaktifan') { if (t.id !== 'aktTanggal') readPick('akt'); loadKeaktifan(); }
  if (t.dataset.filter === 'nilai') loadNilai({ fromFilter: true });
  if (t.dataset.filter === 'rekap') { if (!/rekDari|rekSampai/.test(t.id)) readPick('rek'); loadRekap(); }
  if (t.dataset.absel) { t.checked ? state.absensi.selected.add(t.dataset.absel) : state.absensi.selected.delete(t.dataset.absel); updateBulk(); }
  if (t.id === 'absAll' || t.id === 'absAllHp') { document.querySelectorAll('[data-absel]').forEach(c => { c.checked = t.checked; t.checked ? state.absensi.selected.add(c.dataset.absel) : state.absensi.selected.delete(c.dataset.absel); }); updateBulk(); }
  if (t.dataset.pkGlobal) { document.querySelector(`[data-pk-fields="${CSS.escape(t.dataset.pkGlobal)}"]`).hidden = t.checked; }
  if (t.dataset.pk && /^bobot/.test(t.dataset.key || '')) totalBobotKelas(t.dataset.pk);
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.nilai) {
    const s = state.nilai.siswa.find(x => x.id === t.dataset.id), v = t.value.trim();
    if (s) s[t.dataset.nilai] = v === '' ? null : Number(v.replace(',', '.'));
    if (t.classList.contains('is-invalid')) setFieldError(t, cekNilai(v));
    state.nilai.dirty = JSON.stringify(state.nilai.siswa) !== state.nilai.original;
    setSaveChip('nilSave', state.nilai.dirty ? 'dirty' : 'ok');
  }
  if (t.dataset && t.dataset.tugas) {
    const s = state.nilai.siswa.find(x => x.id === t.dataset.id), v = t.value.trim();
    if (s) { const n = Number(v.replace(',', '.')); if (v === '') delete s.tugasNilai[t.dataset.tugas]; else s.tugasNilai[t.dataset.tugas] = /^s$/i.test(v) ? 'S' : Number.isFinite(n) ? n : v; }
    if (t.classList.contains('is-invalid')) setFieldError(t, cekNilai(v, true));
    state.nilai.dirty = JSON.stringify(state.nilai.siswa) !== state.nilai.original;
    setSaveChip('nilSave', state.nilai.dirty ? 'dirty' : 'ok');
    segarkanTugasUI();
  }
  if (t.hasAttribute && t.hasAttribute('data-bobot')) updateBobotTotal();
  if (t.dataset && t.dataset.pk && /^bobot/.test(t.dataset.key || '')) totalBobotKelas(t.dataset.pk);
});
document.addEventListener('focusout', e => { if (e.target.dataset && (e.target.dataset.nilai || e.target.dataset.tugas)) setFieldError(e.target, cekNilai(e.target.value.trim(), !!e.target.dataset.tugas)); });
document.addEventListener('input', debounce(e => { if (e.target.id === 'rekCari') renderRekapTable(); }, 150));
document.addEventListener('submit', e => {
  if (e.target.id === 'formNilai') { e.preventDefault(); submitNilai(); }
  if (e.target.id === 'formPin') { e.preventDefault(); gantiPinKirim(); }
});
window.addEventListener('popstate', () => { if (Sesi.token && el('loginScreen').hidden) navigateTo(halamanDariHash(), { fromHash: true }); });

// ════════════════════════════════════════════════════════
// BAGIAN 8: BOOT, LOGIN PIN, PWA, PREFETCH
// ════════════════════════════════════════════════════════
function initApp() {
  syncThemeButton(document.documentElement.getAttribute('data-theme') || 'light');
  requestAnimationFrame(() => document.body.classList.add('theme-ready'));
  const today = isoToday();
  ['absTanggal', 'aktTanggal'].forEach(id => { el(id).value = today; el(id).max = today; });
  if (DEMO) {
    const b = el('demoBar'); b.hidden = false;
    b.innerHTML = '<b>Mode demo</b> · data contoh, PIN <b>246810</b>. Isi <code>js/config.js</code> dengan URL /exec untuk memakai data asli.';
    el('loginFoot').innerHTML = 'Mode demo: PIN <b>246810</b>.';
  }
  pasangPinBoxes();
  daftarkanSW();
  const awal = halamanDariHash();
  if (Sesi.token) {
    const boot = Sesi.bootTersimpan();
    if (boot) {                                                   // F5 tanpa menunggu server
      applyConfig(boot); Data.pulihkanSesi(); hideLoadingOverlay(); masukAplikasi(awal);
      API.panggil('getAllConfig', {}, { diam: true }).then(c => { if (hashData(c) !== hashData(boot)) { applyConfig(c); Sesi.simpanBoot(c); } Data.isi('getAllConfig', {}, c); }).catch(() => { });
    } else {
      API.hangatkan('app');
      callApi('getAllConfig').then(c => { applyConfig(c); Sesi.simpanBoot(c); masukAplikasi(awal); })
        .catch(e => { if (e.code !== 'AUTH_REQUIRED') { masukAplikasi(awal); showToast('Profil guru tidak dimuat', e.message, 'warning'); } })
        .finally(hideLoadingOverlay);
    }
  } else { hideLoadingOverlay(); tampilkanLogin(); API.hangatkan('login'); }
}
function halamanDariHash() { const h = location.hash.replace(/^#\/?/, '').split(/[?/]/)[0]; return PAGE_TITLES[h] ? h : 'dashboard'; }

function masukAplikasi(awal) {
  el('loginScreen').hidden = true;
  navigateTo(awal || 'dashboard', { initial: true, force: true });
  Data.prefetch([['getKelasMapel', {}], ['getPengaturan', {}], ['getJadwal', {}]]);     // menu yang hampir pasti dibuka
  setTimeout(prefetchHalamanUtama, 1200);                                                 // v1.6.1: data Absensi/Keaktifan/Nilai/CP/Rekap
  Outbox.tampil(); Outbox.kirim();                                                        // kirim perubahan yang tersimpan di HP
}
function tampilkanLogin(pesan) {
  const s = el('loginScreen'); s.hidden = false;
  el('loginMsg').textContent = pesan || '';
  el('loginMsg').style.color = pesan && /keluar/i.test(pesan) ? 'var(--text-secondary)' : '';
  const boxes = [...document.querySelectorAll('#pinBoxes input')];
  boxes.forEach(b => { b.value = ''; });
  setTimeout(() => boxes[0].focus(), 50);
}
function pinDiisi() { return [...document.querySelectorAll('#pinBoxes input')].map(b => b.value).join(''); }
function pasangPinBoxes() {
  const boxes = [...document.querySelectorAll('#pinBoxes input')];
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => {
      const d = b.value.replace(/\D/g, '');
      if (d.length > 1) {                                          // tempel 6 angka sekaligus
        d.slice(0, 6).split('').forEach((x, j) => { if (boxes[i + j]) boxes[i + j].value = x; });
        boxes[Math.min(5, i + d.length - 1)].focus();
      } else { b.value = d; if (d && boxes[i + 1]) boxes[i + 1].focus(); }
      el('pinBoxes').classList.remove('salah');
      if (pinDiisi().length === 6) el('loginForm').requestSubmit();
    });
    b.addEventListener('paste', e => {
      const d = ((e.clipboardData || window.clipboardData).getData('text') || '').replace(/\D/g, '').slice(0, 6);
      if (!d) return; e.preventDefault();
      d.split('').forEach((x, j) => { if (boxes[j]) boxes[j].value = x; });
      boxes[Math.min(5, d.length - 1)].focus();
      if (pinDiisi().length === 6) el('loginForm').requestSubmit();
    });
    b.addEventListener('keydown', e => {
      if (e.key === 'Backspace' && !b.value && boxes[i - 1]) { boxes[i - 1].focus(); boxes[i - 1].value = ''; }
      if (e.key === 'ArrowLeft' && boxes[i - 1]) boxes[i - 1].focus();
      if (e.key === 'ArrowRight' && boxes[i + 1]) boxes[i + 1].focus();
    });
  });
  el('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const pin = pinDiisi(), btn = el('btnMasuk');
    if (pin.length !== 6) { el('loginMsg').textContent = 'Isi 6 angka PIN.'; return; }
    setBusy(btn, true); el('loginMsg').textContent = '';
    try { await masuk(pin); }
    catch (er) {
      el('pinBoxes').classList.add('salah');
      el('loginMsg').style.color = '';
      el('loginMsg').textContent = er.message || 'PIN tidak bisa diperiksa.';
      boxesKosong();
    } finally { setBusy(btn, false); }
  });
}
function boxesKosong() { const boxes = [...document.querySelectorAll('#pinBoxes input')]; boxes.forEach(b => { b.value = ''; }); boxes[0].focus(); }

/** Login 1 panggilan: authLogin + _sesudah (profil, dashboard). */
async function masuk(pin) {
  Data.hapusSemua();
  const res = await API.panggil('authLogin', { pin }, { lengkap: true, sesudah: [['getAllConfig', {}], ['getDashboardData', {}]] });
  Sesi.simpanToken(res.data.token);
  const [c, d] = res.sesudah || [];
  if (c && c.ok) { applyConfig(c.data); Sesi.simpanBoot(c.data); Data.isi('getAllConfig', {}, c.data); }
  if (d && d.ok) Data.isi('getDashboardData', {}, d.data);
  if (!c || !c.ok) { const cfg = await callApi('getAllConfig'); applyConfig(cfg); Sesi.simpanBoot(cfg); }
  history.replaceState(null, '', '#/dashboard');
  masukAplikasi('dashboard');
}
async function keluar(semua) {
  if (semua) {
    const ok = await confirmDialog({ title: 'Keluar dari semua perangkat?', message: 'Semua HP dan laptop yang memakai REKAPIN harus memasukkan PIN lagi.', confirmLabel: 'Keluar dari semua perangkat' });
    if (!ok) return;
    try { await callApi('keluarSemua'); } catch (e) { return handleWriteError(e); }
  }
  Sesi.hapus(); state.dashData = null;
  document.querySelectorAll('[data-loaded]').forEach(x => { x.removeAttribute('data-loaded'); });
  tampilkanLogin(semua ? 'Semua perangkat sudah keluar.' : 'Anda sudah keluar.');
}

/* ---------- Prefetch: data halaman diambil saat jari/kursor mendekati menu ---------- */
function muatHalaman(id, p = state.pick) {
  switch (id) {
    case 'dashboard': return [['getDashboardData', {}]];
    case 'kelasMapel': return [['getKelasMapel', {}]];
    case 'pengaturan': return [['getPengaturan', {}]];
    case 'absensi': return p.idKelas ? [['getAbsensi', { idKelas: p.idKelas, idMapel: p.idMapel, tanggal: el('absTanggal').value || isoToday() }], ['getSiswaKelas', { idKelas: p.idKelas }], ['getJurnal', { idKelas: p.idKelas, idMapel: p.idMapel, tanggal: el('absTanggal').value || isoToday() }]] : [['getKelasMapel', {}]];
    case 'keaktifan': return p.idKelas ? [['getKeaktifan', { idKelas: p.idKelas, idMapel: p.idMapel, tanggal: el('aktTanggal').value || isoToday() }]] : [['getKelasMapel', {}]];
    case 'nilai': return p.idKelas ? [['getNilai', { idKelas: p.idKelas, idMapel: p.idMapel }]] : [['getKelasMapel', {}]];
    case 'rekap': return p.idKelas && state.rekap.rentang !== 'kustom' ? [['getRekap', { idKelas: p.idKelas, idMapel: p.idMapel, rentang: state.rekap.rentang }], ['getBandingKelas', { idMapel: p.idMapel }]] : [['getKelasMapel', {}]];
    case 'capaian': return [['getCapaian', { idMapel: state.cp.idMapel || p.idMapel || '' }]];
    default: return [];
  }
}
const niatTerakhir = {};
['mouseover', 'touchstart', 'focusin'].forEach(ev => document.addEventListener(ev, e => {
  const a = e.target.closest && e.target.closest('a[data-section]'); if (!a || !Sesi.token) return;
  const id = a.dataset.section;
  if (Date.now() - (niatTerakhir[id] || 0) < 30000) return;
  niatTerakhir[id] = Date.now(); Data.prefetch(muatHalaman(id), true);
}, { passive: true }));

/* ---------- PWA ---------- */
let promptPasang = null;
function daftarkanSW() {
  if (!('serviceWorker' in navigator) || !/^https?:/.test(location.protocol)) return;
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing; if (!w) return;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showToast('Versi baru REKAPIN siap', 'Tutup lalu buka lagi aplikasi untuk memakainya.', 'info'); });
    });
  }).catch(() => { }));
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); promptPasang = e; const b = el('btnPasang'); if (b) b.hidden = false; });
window.addEventListener('appinstalled', () => { const b = el('btnPasang'); if (b) b.hidden = true; showToast('REKAPIN terpasang', 'Buka dari ikon di layar utama.', 'success'); });
async function pasangAplikasi() {
  if (!promptPasang) return showToast('Pasang dari menu browser', 'Chrome: menu ⋮ → Instal aplikasi. Safari iPhone: Bagikan → Tambahkan ke Layar Utama.', 'info');
  promptPasang.prompt(); await promptPasang.userChoice; promptPasang = null; el('btnPasang').hidden = true;
}

/* ---------- Unduh berkas dari base64 (tanpa membagikan tautan Drive) ---------- */
function unduhBase64(base64, nama, mime) {
  const bin = atob(base64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'application/octet-stream' }));
  const a = document.createElement('a'); a.href = url; a.download = nama; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ---------- Pengaturan: Keamanan & Migrasi ---------- */
function renderKeamanan() {
  const box = el('keamananBody'); if (!box) return;
  box.innerHTML = `<div class="set-card">
    <div class="set-section"><h3>Ganti PIN</h3><p class="panel-sub">PIN 6 angka untuk masuk. Setelah diganti, perangkat lain harus memasukkan PIN baru.</p>
      <form id="formPin" class="row g-3" novalidate autocomplete="off">
        <div class="col-md-4"><label class="form-label" for="pinLama">PIN lama</label><input class="form-control" id="pinLama" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password"></div>
        <div class="col-md-4"><label class="form-label" for="pinBaru">PIN baru</label><input class="form-control" id="pinBaru" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" data-help="pinBaruHelp"><div class="form-text" id="pinBaruHelp">6 angka, bukan angka sama atau berurutan.</div></div>
        <div class="col-md-4"><label class="form-label" for="pinUlang">Ulangi PIN baru</label><input class="form-control" id="pinUlang" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password"></div>
        <div class="col-12"><button type="submit" class="btn btn-primary" id="btnGantiPin">Ganti PIN</button></div>
      </form></div>
    <div class="set-section"><h3>Sesi</h3><p class="panel-sub">Perangkat ini tetap masuk selama 30 hari. Gunakan tombol di bawah bila HP hilang atau PIN pernah dilihat orang lain.</p>
      <div class="d-flex flex-wrap gap-2"><button type="button" class="btn btn-secondary" data-action="keluar"><i class="bi bi-box-arrow-left" aria-hidden="true"></i> Keluar dari perangkat ini</button>
      <button type="button" class="btn btn-danger" data-action="keluar-semua"><i class="bi bi-shield-lock" aria-hidden="true"></i> Keluar dari semua perangkat</button></div></div>
    <div class="set-section"><h3>Tentang</h3><p class="panel-sub mb-0">REKAPIN aplikasi ${APP_VERSI}${API.versiServer ? ' · server ' + escapeHtml(API.versiServer) : ''}${DEMO ? ' · mode demo' : ''}. Data tersimpan di Google Sheets milik akun guru.</p></div>
  </div>`;
}
async function gantiPinKirim() {
  const lama = el('pinLama'), baru = el('pinBaru'), ulang = el('pinUlang'), btn = el('btnGantiPin');
  let ok = setFieldError(lama, /^\d{6}$/.test(lama.value) ? '' : 'Isi PIN lama 6 angka.');
  ok = setFieldError(baru, /^\d{6}$/.test(baru.value) ? '' : 'PIN baru harus 6 angka.') && ok;
  ok = setFieldError(ulang, ulang.value === baru.value ? '' : 'Ulangi PIN baru dengan angka yang sama.') && ok;
  if (!ok) return;
  setBusy(btn, true);
  try {
    const r = await callApi('gantiPin', { pinLama: lama.value, pinBaru: baru.value });
    Sesi.simpanToken(r.token);
    [lama, baru, ulang].forEach(i => { i.value = ''; });
    showToast('PIN diganti', 'Perangkat lain harus masuk dengan PIN baru.', 'success');
  } catch (e) {
    if (e.code === 'VALIDATION' && /lama/i.test(e.message)) setFieldError(lama, e.message);
    else if (e.code === 'VALIDATION') setFieldError(baru, e.message);
    else handleWriteError(e);
  } finally { setBusy(btn, false); }
}
const SHEET_MIGRASI = [['Mapel', 'Mata pelajaran', 1], ['Kelas', 'Kelas', 1], ['Siswa', 'Siswa', 1], ['PengaturanKelas', 'Pengaturan per kelas', 1], ['Agenda', 'Agenda', 1],
  ['Absensi', 'Absensi', 1], ['Keaktifan', 'Keaktifan', 1], ['Nilai', 'Nilai', 1], ['PengaturanGlobal', 'Pengaturan global', 0]];
function renderMigrasi() {
  const box = el('migrasiBody'); if (!box) return;
  box.innerHTML = `<div class="set-card">
    <div class="set-section"><h3>Pindahkan data dari spreadsheet lain</h3>
      <p class="panel-sub">Untuk memindahkan data dari database uji, versi lama, atau cadangan REKAPIN. Spreadsheet sumber hanya <b>dibaca</b>. Aman diulang: data yang sudah ada tidak dibuat dobel.</p>
      <label class="form-label" for="migSumber">URL atau ID spreadsheet sumber</label>
      <input class="form-control mb-3" id="migSumber" placeholder="https://docs.google.com/spreadsheets/d/…/edit" autocomplete="off" spellcheck="false" data-help="migHelp">
      <div class="form-text mb-3" id="migHelp">Spreadsheet harus milik akun Google yang sama dengan aplikasi ini.</div>
      <fieldset class="mb-3"><legend class="form-label">Data yang dipindahkan</legend>
        <div class="row g-2">${SHEET_MIGRASI.map(s => `<div class="col-6 col-md-4"><div class="form-check"><input class="form-check-input" type="checkbox" id="mig-${s[0]}" data-mig="${s[0]}" ${s[2] ? 'checked' : ''}><label class="form-check-label" for="mig-${s[0]}">${s[1]}</label></div></div>`).join('')}</div></fieldset>
      <div class="form-check mb-3"><input class="form-check-input" type="checkbox" id="migTimpa"><label class="form-check-label" for="migTimpa">Timpa data yang sudah ada bila berbeda</label><div class="form-text">Biarkan tidak dicentang agar perubahan di aplikasi ini tidak tertimpa.</div></div>
      <div class="d-flex flex-wrap gap-2"><button type="button" class="btn btn-secondary" data-action="migrasi" data-mode="pindai"><i class="bi bi-search" aria-hidden="true"></i> Pindai dulu</button>
        <button type="button" class="btn btn-primary" data-action="migrasi" data-mode="jalankan"><i class="bi bi-arrow-down-up" aria-hidden="true"></i> Jalankan migrasi</button></div>
      <div id="migHasil" class="mt-4" aria-live="polite"></div></div></div>`;
}
async function jalankanMigrasi(btn) {
  const sumber = el('migSumber');
  if (!setFieldError(sumber, sumber.value.trim() ? '' : 'Tempel URL atau ID spreadsheet sumber.')) return;
  const p = { sumber: sumber.value.trim(), sheets: [...document.querySelectorAll('[data-mig]:checked')].map(c => c.dataset.mig), timpa: el('migTimpa').checked };
  if (!p.sheets.length) return showToast('Pilih data yang dipindahkan', '', 'warning');
  const nyata = btn.dataset.mode === 'jalankan';
  if (nyata && !await confirmDialog({ title: 'Jalankan migrasi?', message: 'Data dari spreadsheet sumber ditambahkan ke database REKAPIN ini. Spreadsheet sumber tidak diubah.', confirmLabel: 'Jalankan migrasi', danger: false })) return;
  setBusy(btn, true); showLoading('migHasil', 'table', 4);
  try {
    const r = await callApi(nyata ? 'migrasiJalankan' : 'migrasiPindai', p, nyata ? { sesudah: [['getKelasMapel', {}]] } : {});
    const lap = r.laporan || {};
    el('migHasil').removeAttribute('aria-busy');
    el('migHasil').innerHTML = `<p class="mb-2"><b>${nyata ? 'Migrasi selesai' : 'Hasil pindai (belum ada yang ditulis)'}</b> · sumber: ${escapeHtml(r.sumber.nama)}</p>
      <div class="table-card migrasi-report"><div class="table-responsive"><table class="table mb-0"><thead><tr><th>Data</th><th class="num">Di sumber</th><th class="num">Ditambah</th><th class="num">Diperbarui</th><th class="num">Dilewati</th></tr></thead>
      <tbody>${Object.keys(lap).map(k => `<tr><td data-label="Data" class="cell-title"><span class="cell-main">${escapeHtml((SHEET_MIGRASI.find(s => s[0] === k) || [k, k])[1])}</span></td><td class="num" data-label="Di sumber">${formatAngka(lap[k].sumber)}</td><td class="num" data-label="Ditambah">${formatAngka(lap[k].ditambah)}</td><td class="num" data-label="Diperbarui">${formatAngka(lap[k].diperbarui)}</td><td class="num" data-label="Dilewati">${formatAngka(lap[k].dilewati)}</td></tr>`).join('')}</tbody></table></div></div>
      ${(r.peringatan || []).map(w => `<p class="info-note mt-3 mb-0"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><span>${escapeHtml(w)}</span></p>`).join('')}`;
    if (nyata) { showToast('Migrasi selesai', 'Nilai akhir semua kelas dihitung ulang.', 'success'); document.querySelectorAll('[data-loaded]').forEach(x => x.removeAttribute('data-loaded')); }
  } catch (e) { handleLoadError('migHasil', e, () => jalankanMigrasi(btn)); }
  finally { setBusy(btn, false); }
}

// ════════════════════════════════════════════════════════
// BAGIAN 9: GERAK v3 — tekan, riak, timbul, geser, muncul, hitung naik
// (hanya tampilan; tidak menyentuh data, API, atau login)
// ════════════════════════════════════════════════════════
function prefersReduced() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
function pointerKasar() { return !!(window.matchMedia && matchMedia('(pointer: coarse)').matches); }
function haptic(pola) { try { if (pointerKasar() && navigator.vibrate) navigator.vibrate(pola); } catch (e) { } }
function hueOf(teks) { return [...String(teks || '')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7); }

/** Transisi halaman (View Transitions API); browser lama langsung berganti. */
function withViewTransition(fn) {
  if (document.startViewTransition && !prefersReduced()) { try { document.startViewTransition(fn); return; } catch (e) { } }
  fn();
}

/** Muncul berurutan: setiap [data-reveal] di halaman mendapat jeda bertingkat. */
function reveal(root) {
  if (!root || prefersReduced()) return;
  const items = root.querySelectorAll('[data-reveal]');
  items.forEach((x, i) => x.style.setProperty('--i', i));
  root.classList.remove('is-revealing'); void root.offsetWidth; root.classList.add('is-revealing');
  clearTimeout(root._revealT);
  root._revealT = setTimeout(() => root.classList.remove('is-revealing'), 560 + items.length * 45);
}

/** Pantul kecil saat angka berubah karena aksi. */
function pop(x) { if (!x) return; x.classList.remove('count-pop'); void x.offsetWidth; x.classList.add('count-pop'); }
function popNav(id) {
  const a = document.querySelector(`.bottom-nav [data-section="${id}"]`) || (!BOTTOM_NAV.includes(id) && document.querySelector('.bottom-nav button'));
  if (a) { a.classList.remove('pop'); void a.offsetWidth; a.classList.add('pop'); }
}

/** Angka menghitung naik dari nilai terakhir yang tampil (tidak mengulang dari 0 saat kembali ke menu). */
const _angkaTampil = {};
function countUp(x, ke, { desimal = 0, akhiran = '', kunci = '' } = {}) {
  if (!x) return;
  const dari = kunci in _angkaTampil ? _angkaTampil[kunci] : 0;
  if (kunci) _angkaTampil[kunci] = ke;
  const tulis = v => { x.textContent = (desimal ? formatDesimal(v, desimal) : formatAngka(Math.round(v))) + akhiran; };
  if (prefersReduced() || dari === ke) return tulis(ke);
  const t0 = performance.now(), dur = 900, ease = t => 1 - Math.pow(1 - t, 3);
  cancelAnimationFrame(x._raf);
  const langkah = now => { const p = Math.min(1, (now - t0) / dur); tulis(p < 1 ? dari + (ke - dari) * ease(p) : ke); if (p < 1) x._raf = requestAnimationFrame(langkah); };
  tulis(dari); x._raf = requestAnimationFrame(langkah);
}
/** Hidupkan semua [data-count] dan cincin .ring di dalam root. */
function hidupkanAngka(root) {
  if (!root) return;
  root.querySelectorAll('[data-count]').forEach((x, i) => countUp(x, Number(x.dataset.count), { desimal: Number(x.dataset.dec || 0), akhiran: x.dataset.suffix || '', kunci: root.id + ':' + i }));
  root.querySelectorAll('.ring .value[data-offset]').forEach((c, i) => {
    const k = root.id + ':ring' + i, ke = c.dataset.offset;
    if (k in _angkaTampil || prefersReduced()) { c.style.transition = 'none'; c.setAttribute('stroke-dashoffset', _angkaTampil[k] || ke); void c.getBoundingClientRect(); c.style.transition = ''; }
    _angkaTampil[k] = ke;
    requestAnimationFrame(() => requestAnimationFrame(() => c.setAttribute('stroke-dashoffset', ke)));
  });
}

/** Indikator yang bergeser: sidebar, navigasi bawah, dan tab garis. */
function indikator(wadah, kelas) {
  let ind = wadah.querySelector(':scope > .' + kelas);
  if (!ind) {
    ind = document.createElement(wadah.tagName === 'UL' ? 'li' : 'span');
    ind.className = kelas; ind.setAttribute('aria-hidden', 'true');
    wadah.prepend(ind);
  }
  return ind;
}
function letakkan(ind, wadah, gaya) {
  if (!ind.dataset.ok) { ind.style.transition = 'none'; Object.assign(ind.style, gaya); void ind.offsetWidth; ind.style.transition = ''; ind.dataset.ok = '1'; }
  else Object.assign(ind.style, gaya);
  if (!wadah.classList.contains('has-ind')) wadah.classList.add('has-ind');   // hindari mutasi berulang (observer)
}
function updateIndicators() {
  const sb = document.querySelector('.sidebar-nav');
  if (sb) {
    const a = sb.querySelector('.nav-link.active'), ind = indikator(sb, 'nav-indicator');
    if (a && a.parentElement.offsetParent) letakkan(ind, sb, { transform: `translateY(${a.parentElement.offsetTop}px)` });
    else if (sb.classList.contains('has-ind')) sb.classList.remove('has-ind');
  }
  const bn = document.querySelector('.bottom-nav');
  if (bn) {
    const a = bn.querySelector('a.active, button.active'), ind = indikator(bn, 'nav-indicator');
    if (a && getComputedStyle(bn).display !== 'none') letakkan(ind, bn, { width: a.offsetWidth - 8 + 'px', transform: `translateX(${a.offsetLeft + 4}px)` });
    else if (bn.classList.contains('has-ind')) bn.classList.remove('has-ind');
  }
  document.querySelectorAll('.tabs-line').forEach(t => {
    const b = t.querySelector('button[aria-selected="true"]'), ind = indikator(t, 'tab-ind');
    if (b && t.offsetParent) letakkan(ind, t, { width: b.offsetWidth + 'px', transform: `translateX(${b.offsetLeft}px)` });
  });
}
const aturIndikator = (() => { let raf = 0; return () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; updateIndicators(); }); }; })();

/** Riak di titik sentuh (tombol, chip, menu, baris). */
let _titikKetuk = null;
function initRipple() {
  document.addEventListener('pointerdown', e => {
    _titikKetuk = { x: e.clientX, y: e.clientY };
    const host = e.target.closest('.btn, .chip, .tog, .bottom-nav a, .bottom-nav button, .sidebar-nav .nav-link, .btn-side, .list-row.is-clickable, .tabs-line button, .page-link');
    if (!host || prefersReduced() || host.disabled) return;
    host.classList.add('ripple-host');
    const r = host.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2.2;
    const sp = document.createElement('span');
    sp.className = 'ripple'; sp.setAttribute('aria-hidden', 'true');
    Object.assign(sp.style, { width: size + 'px', height: size + 'px', left: e.clientX - r.left - size / 2 + 'px', top: e.clientY - r.top - size / 2 + 'px' });
    host.appendChild(sp);
    setTimeout(() => sp.remove(), 650);
  }, { passive: true });
}
/** Sorotan cahaya mengikuti kursor (desktop). */
function initSpotlight() {
  if (pointerKasar()) return;
  let raf = 0;
  document.addEventListener('pointermove', e => {
    const k = e.target.closest && e.target.closest('.spotlight');
    if (!k || raf) return;
    raf = requestAnimationFrame(() => { const r = k.getBoundingClientRect(); k.style.setProperty('--mx', e.clientX - r.left + 'px'); k.style.setProperty('--my', e.clientY - r.top + 'px'); raf = 0; });
  }, { passive: true });
}
/** Topbar kaca mendapat bayangan saat halaman digulir. */
function initScrollShadow() {
  const tb = document.querySelector('.topbar'); if (!tb) return;
  const hp = window.matchMedia('(max-width: 991.98px)');
  let last = 0;
  const cek = () => {
    const y = Math.max(0, scrollY);
    tb.classList.toggle('is-scrolled', y > 4);
    if (!hp.matches || y <= 96 || document.body.classList.contains('modal-open')) tb.classList.remove('is-hidden');
    else if (y > last + 6) tb.classList.add('is-hidden');
    else if (y < last - 6) tb.classList.remove('is-hidden');
    if (Math.abs(y - last) > 6) last = y;
  };
  addEventListener('scroll', cek, { passive: true }); cek();
}
function initGerak() {
  initRipple(); initSpotlight(); initScrollShadow(); syncSidebarPin();
  const mo = new MutationObserver(aturIndikator);
  document.querySelectorAll('.sidebar-nav, .bottom-nav, .tabs-line').forEach(w => mo.observe(w, { attributes: true, subtree: true, attributeFilter: ['class', 'aria-selected', 'hidden'] }));
  addEventListener('resize', debounce(updateIndicators, 120));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateIndicators);
  updateIndicators();
}
document.addEventListener('DOMContentLoaded', initGerak);

// ════════════════════════════════════════════════════════
// BAGIAN 10: FITUR v1.3 — antrean offline, jadwal, jurnal, pemanggil acak,
// remedial & pengayaan, rapor siswa, catatan & status siswa, data & semester
// ════════════════════════════════════════════════════════
const jamSekarang = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const menitDari = j => { const [h, m] = String(j || '0:0').split(':').map(Number); return h * 60 + m; };
const hariIniAngka = () => { const d = new Date().getDay(); return d === 0 ? 7 : d; };
const jamTampil = j => String(j || '').replace(':', '.');
const NAMA_HARI_JADWAL = ['', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
function unduhTeks(teks, nama, mime) { unduhBase64(btoa(unescape(encodeURIComponent(teks))), nama, mime || 'text/csv'); }

/* ---------- 2) Antrean offline: perubahan disimpan di HP lalu dikirim saat online ---------- */
const Outbox = {
  KUNCI: 'rekapin_outbox',
  // kunci unik per data: perubahan baru untuk data yang sama menggantikan yang lama (tidak ada dobel)
  AKSI: {
    saveAbsensi: p => [p.idKelas, p.idMapel, p.tanggal], saveKeaktifan: p => [p.idKelas, p.idMapel, p.tanggal, p.idSiswa],
    tambahKeaktifan: p => [p.idEntri], hapusKeaktifan: p => [p.id],
    saveNilai: p => [p.idKelas, p.idMapel], saveJurnal: p => [p.idKelas, p.idMapel, p.tanggal],
    saveCatatanSiswa: p => [p.id], saveRemedial: p => [p.jenis, p.idSiswa, p.idKelas, p.idMapel]
  },
  boleh(a) { return !!this.AKSI[a]; },
  baca() { try { return JSON.parse(localStorage.getItem(this.KUNCI) || '[]'); } catch (e) { return []; } },
  tulis(q) { try { localStorage.setItem(this.KUNCI, JSON.stringify(q)); } catch (e) { } this.tampil(); },
  kunci(a, p) { return a + '|' + this.AKSI[a](p || {}).join('|'); },
  tambah(a, p) {
    const k = this.kunci(a, p), q = this.baca().filter(x => x.k !== k);
    q.push({ k, a, p: Object.assign({}, p), t: Date.now() }); this.tulis(q);
    if (!this._diberi) { this._diberi = true; showToast('Tersimpan di HP', 'Tidak ada sinyal. Perubahan dikirim otomatis saat online.', 'warning'); }
    this.jadwalkan();
    return { __antre: true };
  },
  ada(a, p) { const k = this.kunci(a, p); return this.baca().some(x => x.k === k); },
  buang(a, p) { const k = this.kunci(a, p), q = this.baca(); if (q.some(x => x.k === k)) this.tulis(q.filter(x => x.k !== k)); },
  tampil() {
    const n = this.baca().length, b = el('outboxBtn'); if (!b) return;
    b.hidden = !n; el('outboxN').textContent = n;
    b.setAttribute('aria-label', n + ' perubahan menunggu dikirim. Ketuk untuk kirim sekarang.');
  },
  jadwalkan() { clearTimeout(this._t); this._t = setTimeout(() => this.kirim(), 15000); },
  async kirim(manual) {
    if (this._jalan || DEMO) return;
    const q = this.baca(); if (!q.length) return;
    if (!navigator.onLine || !Sesi.token) { if (manual) showToast('Masih tanpa sinyal', 'Perubahan tetap aman di HP dan dikirim saat online.', 'warning'); this.jadwalkan(); return; }
    this._jalan = true;
    let terkirim = 0; const ditolak = [];
    const hapus = x => this.tulis(this.baca().filter(y => !(y.k === x.k && y.t === x.t)));
    try {
      for (const x of q) {
        try { await API.panggil(x.a, x.p, { diam: true, dariOutbox: true }); terkirim++; hapus(x); }
        catch (e) {
          if (e.code === 'JARINGAN' || e.code === 'SERVER_BUSY') { this.jadwalkan(); break; }
          if (e.code === 'AUTH_REQUIRED') break;
          ditolak.push(e.message); hapus(x);
        }
      }
    } finally { this._jalan = false; }
    if (terkirim) {
      this._diberi = false;
      showToast('Perubahan terkirim', `${terkirim} perubahan dari HP sudah tersimpan di server.`, 'success');
      ['absSave', 'aktSave', 'nilSave'].forEach(id => { const c = el(id); if (c && c.querySelector('.antre')) setSaveChip(id, 'ok'); });
      segarkanDiam();
    }
    if (ditolak.length) showToast('Ada perubahan yang ditolak server', ditolak[0], 'danger');
    else if (manual && !terkirim && this.baca().length) showToast('Belum terkirim', 'Server belum terjangkau. Dicoba lagi otomatis.', 'warning');
  }
};
window.addEventListener('online', () => Outbox.kirim());
document.addEventListener('visibilitychange', () => { if (!document.hidden) Outbox.kirim(); });

/* ---------- 2 fitur) Jadwal mengajar: kelas & mapel terpilih otomatis ---------- */
function slotJadwal(baris) {
  const now = menitDari(jamSekarang()), hari = hariIniAngka();
  const hariIni = (baris || []).filter(b => b.hari === hari).sort((a, b) => a.jamMulai.localeCompare(b.jamMulai));
  if (!hariIni.length) return null;
  const sedang = hariIni.find(b => now >= menitDari(b.jamMulai) - 10 && now <= menitDari(b.jamSelesai) + 10);
  if (sedang) return { ...sedang, jenis: 'sekarang' };
  const selesai = hariIni.filter(b => menitDari(b.jamSelesai) < now).pop();
  const berikut = hariIni.find(b => menitDari(b.jamMulai) > now);
  if (selesai && (!berikut || now - menitDari(selesai.jamSelesai) <= 90)) return { ...selesai, jenis: 'baru' };   // biasanya absensi diisi sesudah jam pelajaran
  return berikut ? { ...berikut, jenis: 'berikut' } : { ...selesai, jenis: 'baru' };
}
const LABEL_SLOT = { sekarang: 'Jam pelajaran sekarang', baru: 'Baru selesai', berikut: 'Berikutnya' };
function pilihDariJadwal(prefix) {
  if (!['abs', 'akt', 'nil'].includes(prefix)) return;
  const info = el(prefix + 'JadwalInfo');
  return callApi('getJadwal').then(j => {
    state.jadwal = j;
    const slot = slotJadwal(j.baris), ada = slot && state.km.kelas.some(k => k.id === slot.idKelas);
    if (!ada) { if (info) info.hidden = true; return; }
    const manual = String(state.pickManual || '').split('|');
    const pilihSendiri = manual[0] === isoToday() && menitDari(manual[1]) >= menitDari(slot.jamMulai) - 10;
    const cocok = state.pick.idKelas === slot.idKelas && state.pick.idMapel === slot.idMapel;
    if (!pilihSendiri && !cocok) { state.pick.idKelas = slot.idKelas; state.pick.idMapel = slot.idMapel; }
    if (!info) return;
    const sama = state.pick.idKelas === slot.idKelas && state.pick.idMapel === slot.idMapel;
    info.hidden = false;
    info.innerHTML = `<i class="bi bi-clock-history" aria-hidden="true"></i> <span>${LABEL_SLOT[slot.jenis]} ${jamTampil(slot.jamMulai)}–${jamTampil(slot.jamSelesai)}: <b>${escapeHtml(slot.namaKelas)}</b> · ${escapeHtml(slot.namaMapel)}${slot.ruang ? ' · ' + escapeHtml(slot.ruang) : ''}</span>`
      + (sama ? '<span class="badge-st h">Sesuai jadwal</span>' : `<button type="button" class="text-link" data-action="pakai-jadwal" data-prefix="${prefix}">Pakai jadwal</button>`);
  }).catch(() => { if (info) info.hidden = true; });
}
function heroJadwalHtml(j) {
  if (!j) return '';
  if (j.perluUnggah) return `<a class="hero-note" href="#" data-action="goto-jadwal"><i class="bi bi-calendar-week" aria-hidden="true"></i><span>Jadwal ${escapeHtml(j.semester || 'semester ini')} belum diunggah. Unggah agar kelas terpilih otomatis.</span><i class="bi bi-arrow-right" aria-hidden="true"></i></a>`;
  const slot = slotJadwal(j.hariIni);
  if (!slot) return `<p class="hero-note is-plain"><i class="bi bi-calendar-check" aria-hidden="true"></i><span>Tidak ada jadwal mengajar hari ini.</span></p>`;
  return `<a class="hero-note" href="#" data-action="buka-slot" data-kelas="${escapeHtml(slot.idKelas)}" data-mapel="${escapeHtml(slot.idMapel)}">
    <i class="bi bi-clock-history" aria-hidden="true"></i><span>${LABEL_SLOT[slot.jenis]} ${jamTampil(slot.jamMulai)}–${jamTampil(slot.jamSelesai)}: <b>${escapeHtml(slot.namaKelas)}</b> · ${escapeHtml(slot.namaMapel)}</span><i class="bi bi-arrow-right" aria-hidden="true"></i></a>`;
}

/* ---------- Pengaturan → Jadwal ---------- */
const TEMPLAT_JADWAL = 'Hari,Jam Mulai,Jam Selesai,Kelas,Mapel,Ruang\nSenin,07.00,08.20,7A,Matematika,R. 7A\nSenin,08.20,09.40,7B,Informatika,Lab Komputer\nSelasa,10.00,11.20,8A,Matematika,R. 8A\n';
function loadJadwalSet() {
  if (!el('jadwalBody')) return;
  if (!el('jadwalBody').dataset.loaded) showLoading('jadwalBody', 'list', 4);
  callApi('getJadwal').then(renderJadwalSet).catch(err => handleLoadError('jadwalBody', err, loadJadwalSet));
}
function renderJadwalSet(j) {
  state.jadwal = j;
  const box = el('jadwalBody'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  const tombol = `<div class="d-flex flex-wrap gap-2 justify-content-end mb-3">
      <button type="button" class="btn btn-secondary" data-action="templat-jadwal"><i class="bi bi-download" aria-hidden="true"></i> Unduh templat</button>
      <button type="button" class="btn btn-secondary" data-action="add-jadwal"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah baris</button>
      <button type="button" class="btn btn-primary" data-action="unggah-jadwal"><i class="bi bi-file-earmark-arrow-up" aria-hidden="true"></i> Unggah jadwal</button></div>`;
  const pesan = j.perluUnggah
    ? `<div class="info-note warn"><i class="bi bi-exclamation-circle" aria-hidden="true"></i><p class="mb-0">${j.baris.length ? `Jadwal ini milik <b>${escapeHtml(j.semesterJadwal || 'semester lalu')}</b>. ` : ''}Unggah jadwal <b>${escapeHtml(j.semester)}</b> dari Excel atau CSV. Jadwal lama diganti seluruhnya.</p></div>`
    : `<div class="info-note"><i class="bi bi-info-circle" aria-hidden="true"></i><p class="mb-0">Jadwal <b>${escapeHtml(j.semester)}</b> aktif. Saat membuka Absensi, Keaktifan, atau Nilai, kelas yang sedang diajar terpilih otomatis.</p></div>`;
  if (!j.baris.length) { box.innerHTML = pesan + tombol + '<div id="jadwalEmpty"></div>'; return showState('jadwalEmpty', 'empty', { icon: 'bi-calendar', title: 'Belum ada jadwal mengajar', text: 'Unduh templat, isi hari, jam, kelas, dan mapel, lalu unggah di sini.', actionLabel: 'Unggah jadwal', actionIcon: 'bi-file-earmark-arrow-up', onAction: openUnggahJadwal }); }
  const hariAda = [...new Set(j.baris.map(b => b.hari))].sort();
  box.innerHTML = pesan + tombol + `<div class="week-grid">${hariAda.map(h => `<div class="tile day-col"><h3 class="day-name">${NAMA_HARI_JADWAL[h]}${h === hariIniAngka() ? ' <span class="badge-st i">Hari ini</span>' : ''}</h3>
    <ul class="slot-list">${j.baris.filter(b => b.hari === h).map(b => `<li class="slot">
      <span class="slot-time">${jamTampil(b.jamMulai)}<small>${jamTampil(b.jamSelesai)}</small></span>
      <span class="grow"><b>${escapeHtml(b.namaKelas)}</b><small>${escapeHtml(b.namaMapel)}${b.ruang ? ' · ' + escapeHtml(b.ruang) : ''}</small></span>
      <span class="row-actions"><button type="button" class="btn-icon" data-action="edit-jadwal" data-id="${escapeHtml(b.id)}" aria-label="Ubah jadwal ${escapeHtml(b.namaKelas)} ${NAMA_HARI_JADWAL[h]}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
        <button type="button" class="btn-icon danger" data-action="delete-jadwal" data-id="${escapeHtml(b.id)}" aria-label="Hapus jadwal ${escapeHtml(b.namaKelas)} ${NAMA_HARI_JADWAL[h]}"><i class="bi bi-trash" aria-hidden="true"></i></button></span></li>`).join('')}</ul></div>`).join('')}</div>`;
}
function openUnggahJadwal() {
  let token = null;
  openFormModal({
    title: 'Unggah jadwal mengajar', saveLabel: 'Simpan jadwal',
    bodyHtml: `<p class="text-muted small mb-3">Kolom yang dibaca: <b>Hari</b>, <b>Jam Mulai</b>, <b>Jam Selesai</b>, <b>Kelas</b>, <b>Mapel</b>, dan <b>Ruang</b> (boleh kosong). Jam ditulis 07.00 atau 07:00. Kelas atau mapel yang belum ada dibuat otomatis. Jadwal lama diganti.</p>
      <label class="dropzone" id="jdwDrop"><i class="bi bi-calendar-week" aria-hidden="true"></i>
        <span>Seret &amp; lepas berkas jadwal di sini, atau <span class="text-link">pilih berkas</span></span>
        <small>.xlsx, .xls, atau .csv · maksimal 5 MB</small>
        <input type="file" id="jdwFile" accept=".xlsx,.xls,.csv"></label>
      <div id="jdwResult" class="mt-3" aria-live="polite"></div>`,
    onSubmit: async (form, btn, m) => {
      if (!token) return showToast('Pilih berkas dulu', 'Jadwal diperiksa sebelum disimpan.', 'warning');
      setBusy(btn, true);
      try {
        const r = await callApi('simpanJadwal', { token }, { sesudah: [['getJadwal', {}], ['getKelasMapel', {}]] });
        m.hide();
        showToast(`${r.jumlah} jam pelajaran tersimpan`, [r.semester, r.kelasBaru ? r.kelasBaru + ' kelas baru' : '', r.mapelBaru ? r.mapelBaru + ' mapel baru' : ''].filter(Boolean).join(' · '), 'success');
        loadJadwalSet();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  const save = el('formModalSave'); save.disabled = true;
  const drop = el('jdwDrop'), input = el('jdwFile');
  const handle = file => {
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) return showState('jdwResult', 'error', { title: 'Format berkas tidak didukung', text: 'Gunakan berkas .xlsx, .xls, atau .csv.' });
    showLoading('jdwResult', 'table', 3); save.disabled = true; token = null;
    const reader = new FileReader();
    reader.onload = () => callApi('previewJadwal', { namaBerkas: file.name, mimeType: file.type || 'application/octet-stream', base64: String(reader.result).split(',')[1] })
      .then(r => {
        token = r.token;
        const box = el('jdwResult'); box.removeAttribute('aria-busy');
        box.innerHTML = `<p class="small mb-2"><b>${escapeHtml(file.name)}</b> · <span class="ok">${r.jumlahValid} siap disimpan</span>${r.jumlahGagal ? ` · <span class="bad">${r.jumlahGagal} baris salah, tidak ikut disimpan</span>` : ''}</p>
          <div class="table-card import-preview"><div class="table-responsive"><table class="table mb-0">
          <thead><tr><th class="th-upper">Baris</th><th class="th-upper">Hari</th><th class="th-upper">Jam</th><th class="th-upper">Kelas</th><th class="th-upper">Mapel</th><th class="th-upper">Status</th></tr></thead>
          <tbody>${r.rows.map(x => `<tr class="${x.valid ? '' : 'row-bad'}"><td data-label="Baris">${x.baris}</td><td data-label="Hari" class="cell-title"><span class="cell-main fw-normal">${escapeHtml(x.namaHari)}</span></td>
            <td data-label="Jam">${x.jamMulai ? jamTampil(x.jamMulai) + '–' + jamTampil(x.jamSelesai) : '–'}</td><td data-label="Kelas">${escapeHtml(x.kelas || '–')}</td><td data-label="Mapel">${escapeHtml(x.mapel || '–')}</td>
            <td data-label="Status" class="${x.valid ? 'ok' : 'bad'}"><i class="bi ${x.valid ? 'bi-check-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i> ${escapeHtml(x.pesan)}</td></tr>`).join('')}</tbody></table></div></div>`;
        save.disabled = !r.jumlahValid;
        save.textContent = r.jumlahValid ? `Simpan ${r.jumlahValid} jam pelajaran` : 'Simpan jadwal';
      }).catch(err => handleLoadError('jdwResult', err, () => handle(file)));
    reader.readAsDataURL(file);
  };
  input.onchange = () => handle(input.files[0]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('is-over'); handle(e.dataTransfer.files[0]); };
}
function openJadwalForm(b = null) {
  ensurePilihan().then(km => {
    const opsi = (list, pilih) => list.map(x => `<option value="${escapeHtml(x.id)}" ${x.id === pilih ? 'selected' : ''}>${escapeHtml(x.nama)}</option>`).join('');
    openFormModal({
      title: b ? 'Ubah jam pelajaran' : 'Tambah jam pelajaran', saveLabel: 'Simpan',
      bodyHtml: `<div class="row g-3">
        <div class="col-12 col-md-4"><label class="form-label" for="jfHari">Hari</label><select class="form-select" id="jfHari">${[1, 2, 3, 4, 5, 6].map(h => `<option value="${h}" ${b && b.hari === h ? 'selected' : ''}>${NAMA_HARI_JADWAL[h]}</option>`).join('')}</select></div>
        <div class="col-6 col-md-4"><label class="form-label" for="jfMulai">Jam mulai</label><input class="form-control" type="time" id="jfMulai" value="${b ? b.jamMulai : '07:00'}"></div>
        <div class="col-6 col-md-4"><label class="form-label" for="jfSelesai">Jam selesai</label><input class="form-control" type="time" id="jfSelesai" value="${b ? b.jamSelesai : '08:20'}"></div>
        <div class="col-md-4"><label class="form-label" for="jfKelas">Kelas</label><select class="form-select" id="jfKelas">${opsi(km.kelas, b && b.idKelas)}</select></div>
        <div class="col-md-4"><label class="form-label" for="jfMapel">Mata pelajaran</label><select class="form-select" id="jfMapel">${opsi(km.mapel, b ? b.idMapel : (km.kelas[0] || {}).idMapel)}</select></div>
        <div class="col-md-4"><label class="form-label" for="jfRuang">Ruang <span class="text-muted">(opsional)</span></label><input class="form-control" id="jfRuang" maxlength="30" value="${escapeHtml(b ? b.ruang : '')}"></div></div>`,
      onSubmit: async (form, btn, m) => {
        if (!km.kelas.length) return showToast('Tambah kelas dulu', 'Jadwal memerlukan kelas.', 'warning');
        setBusy(btn, true);
        try {
          await callApi('saveJadwalBaris', { id: b ? b.id : null, hari: el('jfHari').value, jamMulai: el('jfMulai').value, jamSelesai: el('jfSelesai').value, idKelas: el('jfKelas').value, idMapel: el('jfMapel').value, ruang: el('jfRuang').value.trim() }, { sesudah: [['getJadwal', {}]] });
          m.hide(); showToast('Jadwal disimpan', '', 'success'); loadJadwalSet();
        } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
      }
    });
  });
}

/* ---------- 1 fitur) Jurnal mengajar per pertemuan (di halaman Absensi) ---------- */
function loadJurnal() {
  const box = el('jurnalBox'); if (!box || !state.absensi.siswa.length) { if (box) box.innerHTML = ''; return; }
  callApi('getJurnal', absKey()).then(renderJurnal).catch(() => { box.innerHTML = ''; });
}
function renderJurnal(d) {
  const box = el('jurnalBox'), j = d.jurnal || {}, pilih = new Set(j.menonjol || []);
  state.jurnalPilih = pilih;
  const tgl = absKey().tanggal;
  box.innerHTML = `<div class="tile jurnal-card">
    <div class="panel-head"><div><h2 class="section-title">Jurnal pertemuan</h2><p class="panel-sub">${formatTglPanjang(tgl)}${d.sebelumnya ? ` · sebelumnya (${formatTglPendek(d.sebelumnya.tanggal)}): ${escapeHtml(d.sebelumnya.materi)}` : ''}</p></div>
      <span id="jurSave" aria-live="polite">${d.jurnal ? '<span class="save-chip ok"><i class="bi bi-check-circle" aria-hidden="true"></i> Tersimpan</span>' : ''}</span></div>
    <div class="row g-3">
      <div class="col-12"><label class="form-label" for="jurMateri">Materi yang diajarkan</label><input class="form-control" id="jurMateri" maxlength="300" value="${escapeHtml(j.materi || '')}" placeholder="Contoh: Operasi hitung pecahan"></div>
      <div class="col-md-6"><label class="form-label" for="jurKegiatan">Kegiatan pembelajaran <span class="text-muted">(opsional)</span></label><textarea class="form-control" id="jurKegiatan" rows="2" maxlength="1000" placeholder="Contoh: Diskusi kelompok, latihan soal">${escapeHtml(j.kegiatan || '')}</textarea></div>
      <div class="col-md-6"><label class="form-label" for="jurCatatan">Catatan kelas <span class="text-muted">(opsional)</span></label><textarea class="form-control" id="jurCatatan" rows="2" maxlength="1000" placeholder="Contoh: Kelas kondusif, 3 siswa belum paham">${escapeHtml(j.catatan || '')}</textarea></div>
      <div class="col-12"><span class="form-label d-block" id="jurMenonjolLbl">Siswa yang menonjol <span class="text-muted">(ketuk nama)</span></span>
        <div class="chip-group chip-wrap" role="group" aria-labelledby="jurMenonjolLbl">${state.absensi.siswa.map(s => `<button type="button" class="chip" data-action="jurnal-siswa" data-id="${escapeHtml(s.id)}" aria-pressed="${pilih.has(s.id)}">${escapeHtml(s.nama.split(' ').slice(0, 2).join(' '))}</button>`).join('')}</div></div>
    </div>
    <div class="d-flex flex-wrap gap-2 justify-content-end mt-4">
      ${d.jurnal ? '<button type="button" class="btn btn-secondary" data-action="jurnal-hapus"><i class="bi bi-trash" aria-hidden="true"></i> Hapus jurnal</button>' : ''}
      <button type="button" class="btn btn-primary" data-action="jurnal-simpan" id="btnJurnal"><i class="bi bi-journal-text" aria-hidden="true"></i> Simpan jurnal</button></div></div>`;
}
async function simpanJurnal(btn) {
  const materi = el('jurMateri').value.trim();
  if (!materi) { setFieldError(el('jurMateri'), 'Isi materi yang diajarkan.'); el('jurMateri').focus(); return; }
  setFieldError(el('jurMateri'), '');
  setBusy(btn, true);
  try {
    const r = await callApi('saveJurnal', { ...absKey(), materi, kegiatan: el('jurKegiatan').value.trim(), catatan: el('jurCatatan').value.trim(), menonjol: [...(state.jurnalPilih || [])] });
    el('jurSave').innerHTML = r && r.__antre ? '<span class="save-chip antre"><i class="bi bi-cloud-arrow-up" aria-hidden="true"></i> Disimpan di HP</span>' : '<span class="save-chip ok"><i class="bi bi-check-circle" aria-hidden="true"></i> Tersimpan</span>';
    if (!(r && r.__antre)) showToast('Jurnal disimpan', formatTglPanjang(absKey().tanggal), 'success');
  } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
}

/* ---------- 3 fitur) Pemanggil siswa acak (kuis lisan) ---------- */
async function openPemanggilAcak() {
  if (!state.keaktifan.siswa.length) return showToast('Belum ada siswa', 'Pilih kelas yang sudah berisi siswa.', 'warning');
  const k = aktKey(), kunciSesi = [k.idKelas, k.idMapel, k.tanggal].join('|');
  state.acak = state.acak && state.acak.kunci === kunciSesi ? state.acak : { kunci: kunciSesi, sudah: new Set(), ulang: false };
  let hadir = null;
  try { const a = await callApi('getAbsensi', k); if (a && a.tersimpan) hadir = new Set(a.siswa.filter(s => (s.status || 'H') === 'H').map(s => s.id)); } catch (e) { }
  const calon = () => state.keaktifan.siswa.filter(s => (!hadir || hadir.has(s.id)) && (state.acak.ulang || !state.acak.sudah.has(s.id)));
  openFormModal({ title: 'Panggil siswa acak', hideFooter: true, bodyHtml: `<div class="acak">
    <p class="acak-info" id="acakInfo"></p>
    <div class="acak-stage" aria-live="polite"><span class="acak-nama" id="acakNama">Siap?</span><span class="acak-sub" id="acakSub">Ketuk "Acak nama" untuk memilih siswa</span></div>
    <div class="acak-aksi" id="acakAksi" hidden>
      <button type="button" class="tog benar acak-btn" data-acak="Benar"><i class="bi bi-check-lg" aria-hidden="true"></i> Benar +${state.keaktifan.poinBenar}</button>
      <button type="button" class="tog salah acak-btn" data-acak="Salah"><i class="bi bi-x-lg" aria-hidden="true"></i> Salah +${state.keaktifan.poinSalah}</button>
      <button type="button" class="btn btn-secondary acak-btn" data-acak="lewati">Lewati</button></div>
    <button type="button" class="btn btn-primary btn-lg w-100 mt-3" id="acakGo"><i class="bi bi-shuffle" aria-hidden="true"></i> Acak nama</button>
    <div class="form-check form-switch mt-3"><input class="form-check-input" type="checkbox" role="switch" id="acakUlang" ${state.acak.ulang ? 'checked' : ''}>
      <label class="form-check-label" for="acakUlang">Siswa yang sudah dipanggil boleh terpilih lagi</label></div></div>` });
  let pilihan = null;
  const info = () => { const n = calon().length; el('acakInfo').innerHTML = hadir ? `${n} siswa hadir${state.acak.ulang ? '' : ' belum dipanggil'}` : `${n} siswa${state.acak.ulang ? '' : ' belum dipanggil'} · absensi hari ini belum diisi, semua siswa ikut diacak`; };
  info();
  el('acakUlang').onchange = e => { state.acak.ulang = e.target.checked; info(); };
  el('acakGo').onclick = () => {
    const c = calon();
    if (!c.length) { el('acakNama').textContent = 'Semua sudah dipanggil'; el('acakSub').textContent = 'Nyalakan "boleh terpilih lagi" untuk mengulang.'; el('acakAksi').hidden = true; return; }
    pilihan = c[Math.floor(Math.random() * c.length)];
    const nama = el('acakNama'), go = el('acakGo'); go.disabled = true; el('acakAksi').hidden = true;
    const selesai = () => {
      nama.textContent = pilihan.nama; nama.classList.remove('is-rolling'); pop(nama);
      { const h = pilihan.hari || [], nb = h.filter(x => x.jenis === 'Benar').length; el('acakSub').textContent = h.length ? `Hari ini sudah maju ${h.length}× (${nb} benar, ${h.length - nb} salah)` : `Total poin semester: ${formatAngka(pilihan.totalPoin)}`; }
      el('acakAksi').hidden = false; go.disabled = false; go.innerHTML = '<i class="bi bi-shuffle" aria-hidden="true"></i> Acak lagi'; haptic(12);
    };
    if (prefersReduced() || c.length === 1) return selesai();
    nama.classList.add('is-rolling');
    let n = 0, jeda = 45;
    const putar = () => { nama.textContent = c[Math.floor(Math.random() * c.length)].nama; n++; jeda *= 1.12; if (n < 16) setTimeout(putar, jeda); else selesai(); };
    putar();
  };
  document.querySelectorAll('#formModalBody [data-acak]').forEach(b => b.onclick = () => {
    if (!pilihan) return;
    const jenis = b.dataset.acak;
    state.acak.sudah.add(pilihan.id);
    if (jenis !== 'lewati') setAktif(pilihan.id, jenis);                 // v1.6.2: boleh maju berkali-kali
    if (jenis !== 'lewati') showToast(`${pilihan.nama.split(' ')[0]}: ${jenis}`, `+${poinOf(jenis)} poin keaktifan`, 'success');
    el('acakAksi').hidden = true; el('acakSub').textContent = jenis === 'lewati' ? 'Dilewati' : `Tercatat ${jenis}`;
    info();
  });
}

/* ---------- 4 fitur) Remedial & pengayaan (tab di halaman Nilai) ---------- */
function loadRemedial() {
  const box = el('tableRemedial');
  if (!box.dataset.loaded) showLoading('tableRemedial', 'table', 5);
  callApi('getRemedial', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }).then(renderRemedial).catch(err => handleLoadError('tableRemedial', err, loadRemedial));
}
const STATUS_REM = { 'tuntas-katrol': ['s', 'bi-arrow-up-circle', 'Tuntas lewat katrol'], perlu: ['a', 'bi-exclamation-circle', 'Perlu remedial'], 'tuntas-remedial': ['i', 'bi-arrow-repeat', 'Tuntas setelah remidi'], tuntas: ['h', 'bi-check-lg', 'Tuntas'], belum: ['neutral', 'bi-hourglass', 'Belum dinilai'] };
function renderRemedial(d) {
  state.remedial = d; state.remFilter = state.remFilter || (d.ringkas.perlu ? 'perlu' : 'semua');
  const box = el('tableRemedial'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  if (!d.siswa.length) return showState('tableRemedial', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini' });
  const R = d.ringkas, saring = { perlu: s => s.status === 'perlu', tuntas: s => s.status === 'tuntas' || s.status === 'tuntas-remedial', semua: () => true }[state.remFilter] || (() => true);
  const rows = d.siswa.filter(saring);
  box.innerHTML = `<div class="sum-grid rem-sum">
      <div class="sum-tile a"><span class="sum-dot" aria-hidden="true"><i class="bi bi-exclamation-lg"></i></span><span class="sum-txt"><b>${R.perlu}</b><span>Perlu remedial</span></span></div>
      <div class="sum-tile i"><span class="sum-dot" aria-hidden="true"><i class="bi bi-arrow-repeat"></i></span><span class="sum-txt"><b>${R.tuntasRemedial}</b><span>Tuntas setelah remidi</span></span></div>
      <div class="sum-tile h"><span class="sum-dot" aria-hidden="true"><i class="bi bi-check-lg"></i></span><span class="sum-txt"><b>${R.tuntas}</b><span>Tuntas</span></span></div>
      <div class="sum-tile s"><span class="sum-dot" aria-hidden="true"><i class="bi bi-hourglass"></i></span><span class="sum-txt"><b>${R.belum}</b><span>Belum dinilai</span></span></div></div>
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
      <div class="chip-group" role="group" aria-label="Saring siswa">${[['perlu', 'Perlu remedial'], ['tuntas', 'Sudah tuntas'], ['semua', 'Semua']].map(([k, l]) => `<button type="button" class="chip" data-action="rem-filter" data-f="${k}" aria-pressed="${state.remFilter === k}">${l}</button>`).join('')}</div>
      <span class="text-muted small">KKM ${d.kkm}${d.naikKkm ? ' · remedial ≥ KKM membuat status tuntas (nilai akhir tetap)' : ''}</span></div>
    ${rows.length ? `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
      <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="num">${kelasContoh() ? 'Nilai' : 'Skor Asli'}</th>${kelasContoh() ? '' : '<th class="num">Nilai Akhir</th>'}<th>Status</th><th>Remedial / Pengayaan</th></tr></thead>
      <tbody>${rows.map((s, i) => { const st = STATUS_REM[s.status], rec = s.status === 'tuntas' ? s.pengayaan : s.remedial, jenis = s.status === 'tuntas' ? 'pengayaan' : 'remedial';   // tuntas-katrol tetap boleh remedial
        return `<tr><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}</span></td>
        <td class="num" data-label="Nilai asli">${s.nilaiAsli == null ? '–' : formatDesimal(s.nilaiAsli)}</td>${kelasContoh() ? '' : `<td class="num" data-label="Nilai akhir">${s.nilaiAkhir == null ? '–' : formatDesimal(s.nilaiAkhir)}</td>`}
        <td data-label="Status"><span class="badge-st ${st[0]}"><i class="bi ${st[1]}" aria-hidden="true"></i>${st[2]}</span></td>
        <td data-label="${jenis === 'remedial' ? 'Remedial' : 'Pengayaan'}">${s.status === 'belum' ? '<span class="text-muted small">Lengkapi tugas, UTS, UAS dulu</span>'
          : `<div class="rem-cell">${rec ? `<span><b>${formatDesimal(rec.nilai)}</b> <small class="text-muted">${formatTglPendek(rec.tanggal)}${rec.percobaan > 1 ? ' · percobaan ke-' + rec.percobaan : ''}</small></span>` : ''}
            <button type="button" class="btn btn-${rec ? 'secondary' : 'primary'} btn-sm" data-action="rem-catat" data-id="${escapeHtml(s.id)}" data-jenis="${jenis}">${rec ? 'Ubah' : jenis === 'remedial' ? 'Catat remedial' : 'Catat pengayaan'}</button></div>`}</td></tr>`; }).join('')}</tbody></table></div></div>`
    : '<div id="remEmpty"></div>'}`;
  if (!rows.length) showState('remEmpty', 'done', { icon: 'bi-emoji-smile', title: state.remFilter === 'perlu' ? 'Tidak ada yang perlu remedial' : 'Tidak ada siswa di daftar ini', text: state.remFilter === 'perlu' ? 'Semua siswa yang sudah dinilai mencapai KKM.' : '' });
}
function openRemedialForm(s, jenis, sesudah) {
  const rec = s[jenis] || {};
  openFormModal({
    title: (jenis === 'remedial' ? 'Remedial ' : 'Pengayaan ') + s.nama, saveLabel: 'Simpan',
    bodyHtml: `<p class="text-muted small">Skor asli ${s.nilaiAsli == null ? '–' : formatDesimal(s.nilaiAsli)} · KKM ${state.remedial.kkm}.${jenis === 'remedial' && state.remedial.naikKkm ? ' Nilai remedial ≥ KKM membuat status tuntas; nilai akhir tetap dari pita kelas.' : ''}</p>
      <div class="row g-3"><div class="col-6"><label class="form-label" for="rfNilai">Nilai ${jenis}</label><input class="form-control" id="rfNilai" inputmode="decimal" value="${rec.nilai ?? ''}" placeholder="0–100"></div>
      <div class="col-6"><label class="form-label" for="rfTgl">Tanggal</label><input class="form-control" type="date" id="rfTgl" value="${rec.tanggal || isoToday()}" max="${isoToday()}"></div>
      <div class="col-12"><label class="form-label" for="rfCat">Catatan <span class="text-muted">(opsional)</span></label><input class="form-control" id="rfCat" maxlength="300" value="${escapeHtml(rec.catatan || '')}" placeholder="${jenis === 'remedial' ? 'Contoh: Tes ulang lisan bab pecahan' : 'Contoh: Soal pemecahan masalah tingkat lanjut'}"></div>
      ${rec.nilai != null ? '<div class="col-12 form-text">Kosongkan nilai lalu simpan untuk menghapus catatan ini.</div>' : ''}</div>`,
    onSubmit: async (form, btn, m) => {
      const v = el('rfNilai').value.trim(), err = cekNilai(v);
      if (err || (v === '' && rec.nilai == null)) { setFieldError(el('rfNilai'), err || 'Isi nilai 0–100.'); return; }
      setBusy(btn, true);
      try {
        await callApi('saveRemedial', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, idSiswa: s.id, jenis, nilai: v === '' ? null : Number(v.replace(',', '.')), tanggal: el('rfTgl').value, catatan: el('rfCat').value.trim() },
          { sesudah: [['getRemedial', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }], ['getNilai', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }]] });
        m.hide(); showToast(v === '' ? 'Catatan dihapus' : (jenis === 'remedial' ? 'Remedial dicatat' : 'Pengayaan dicatat'), s.nama, 'success'); loadRemedial(); if (sesudah) sesudah();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}

/* ---------- 5 fitur) Rapor perkembangan per siswa ---------- */
function openRapor(idSiswa, idMapel) {
  state.rapor = { idSiswa, idMapel: idMapel || null };
  bootstrap.Modal.getOrCreateInstance(el('raporModal')).show();
  showLoading('raporBody', 'list', 6);
  const p = { idSiswa, idMapel, rentang: state.rekap ? state.rekap.rentang : 'semester' };
  if (p.rentang === 'kustom') { p.dari = el('rekDari').value; p.sampai = el('rekSampai').value; }
  callApi('getRaporSiswa', p).then(renderRapor).catch(err => handleLoadError('raporBody', err, () => openRapor(idSiswa, idMapel)));
}
function renderRapor(d) {
  const box = el('raporBody'); box.removeAttribute('aria-busy');
  el('raporTitle').textContent = 'Rapor ' + d.siswa.nama;
  const C = 2 * Math.PI * 22, off = v => (C * (1 - Math.max(0, Math.min(100, v || 0)) / 100)).toFixed(1);
  const kh = d.kehadiran, ka = d.keaktifan, n = d.nilai, banding = (a, b) => a == null || b == null ? '' : `<span class="delta ${a > b ? 'up' : a < b ? 'down' : 'flat'}">${a >= b ? 'di atas' : 'di bawah'} rata-rata kelas ${formatDesimal(b)}</span>`;
  box.innerHTML = `<div class="rapor" id="raporIsi">
    <header class="rapor-kop"><img src="./img/logo.png" alt="" width="44" height="55"><div><b>${escapeHtml(d.sekolah)}</b><span>Rapor perkembangan siswa · ${escapeHtml(d.semester)}</span></div></header>
    <div class="rapor-id">
      <div><span>Nama</span><b>${escapeHtml(d.siswa.nama)}</b></div><div><span>NISN</span><b>${escapeHtml(d.siswa.nisn || '–')}</b></div>
      <div><span>Kelas</span><b>${escapeHtml(d.siswa.kelas)}${d.siswa.aktif ? '' : ' (nonaktif)'}</b></div>
      <div><span>Mata pelajaran</span>${d.mapel.length > 1 ? `<select class="form-select form-select-sm no-print" id="raporMapel" aria-label="Mata pelajaran">${d.mapel.map(m => `<option value="${escapeHtml(m.id)}" ${m.id === d.idMapel ? 'selected' : ''}>${escapeHtml(m.nama)}</option>`).join('')}</select><b class="only-print">${escapeHtml(d.namaMapel)}</b>` : `<b>${escapeHtml(d.namaMapel)}</b>`}</div>
      <div><span>Periode</span><b>${formatTglPendek(d.dari)} – ${formatTglPendek(d.sampai)}</b></div></div>
    <div class="rapor-stats">
      <div class="stat" style="--stat-tone: var(--chart-2)"><div class="stat-top"><span class="stat-label">Kehadiran</span><span class="stat-icon green"><i class="bi bi-clipboard-check" aria-hidden="true"></i></span></div>
        <div class="stat-mid"><div class="stat-value">${kh.persen == null ? '–' : formatDesimal(kh.persen) + '<small>%</small>'}</div>
        <svg class="ring" viewBox="0 0 56 56" aria-hidden="true"><circle class="track" cx="28" cy="28" r="22" fill="none" stroke-width="6"/><circle class="value" cx="28" cy="28" r="22" fill="none" stroke-width="6" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off(kh.persen)}"/></svg></div>
        <div class="stat-foot"><span>H ${kh.H} · S ${kh.S} · I ${kh.I} · A ${kh.A}</span>${banding(kh.persen, kh.rataKelas)}</div></div>
      <div class="stat" style="--stat-tone: var(--chart-1)"><div class="stat-top"><span class="stat-label">Keaktifan</span><span class="stat-icon"><i class="bi bi-star" aria-hidden="true"></i></span></div>
        <div class="stat-value">${ka.skor == null ? '–' : formatDesimal(ka.skor) + '<small>/100</small>'}</div>
        <div class="stat-foot"><span>${ka.benar} benar · ${ka.salah} salah · ${formatAngka(ka.totalPoin)} poin</span>${banding(ka.skor, ka.rataKelas)}</div></div>
      ${kelasContoh() ? `<div class="stat" style="--stat-tone: var(--chart-3)"><div class="stat-top"><span class="stat-label">Nilai</span><span class="stat-icon yellow"><i class="bi bi-journal-check" aria-hidden="true"></i></span></div>
        <div class="stat-value">${n.asli == null ? '–' : formatDesimal(n.asli) + '<small>/100</small>'}</div>
        <div class="stat-foot">${n.asli == null ? '<span>Nilai tugas, UTS, atau UAS belum lengkap</span>' : pilSiswa({ nilaiAsli: n.asli, viaRemedial: n.viaRemedial, remedial: d.remedial ? d.remedial.nilai : null }, d.kkm)}</div></div></div>` : `<div class="stat" style="--stat-tone: var(--chart-3)"><div class="stat-top"><span class="stat-label">Nilai akhir</span><span class="stat-icon yellow"><i class="bi bi-journal-check" aria-hidden="true"></i></span></div>
        <div class="stat-value">${n.akhir == null ? '–' : formatAngka(Math.round(n.akhir)) + '<small>/100</small>'}</div>
        <div class="stat-foot">${n.akhir == null ? '<span>Belum ada nilai</span>' : `<span class="grade-pill ${n.viaRemedial ? 'tuntas-remidi' : n.tuntas ? 'tuntas' : 'katrol'}">${n.viaRemedial ? 'Tuntas setelah remidi' : n.tuntas ? 'Tuntas' : 'Belum tuntas – perlu remedial'}</span><span class="rapor-skor">Skor asli ${formatDesimal(n.asli)}${n.nilaiKkm ? ' · nilai KKM' : ''}</span>`}${banding(n.akhir, n.rataKelas)}</div></div></div>`}
    <div class="bento rapor-charts">
      <div class="tile lg-8"><div class="panel-head"><div><h3 class="section-title">Poin keaktifan per pertemuan</h3><p class="panel-sub">Garis biru siswa, garis abu rata-rata kelas</p></div></div>
        ${ka.labels.length ? '<div class="chart-box"><canvas id="raporLine" role="img" aria-label="Grafik poin keaktifan siswa dibanding rata-rata kelas"></canvas></div>' : '<div id="raporLineKosong"></div>'}</div>
      <div class="tile lg-4"><div class="panel-head"><div><h3 class="section-title">Komponen nilai</h3><p class="panel-sub">Garis putus-putus = KKM ${d.kkm}</p></div></div>
        <div class="chart-box"><canvas id="raporBar" role="img" aria-label="Nilai tugas ${n.tugas ?? '-'}, UTS ${n.uts ?? '-'}, UAS ${n.uas ?? '-'}, ${kelasContoh() ? 'nilai ' + (n.asli ?? '-') : 'nilai akhir ' + (n.akhir ?? '-')}"></canvas></div></div>
      <div class="tile lg-6"><div class="panel-head"><h3 class="section-title">Tidak hadir</h3></div>
        ${kh.tidakHadir.length ? `<div class="absen-list">${kh.tidakHadir.map(a => `<span class="badge-st ${a.status.toLowerCase()}"><i class="bi ${STATUS_IKON[a.status]}" aria-hidden="true"></i>${formatTglPendek(a.tanggal)} · ${STATUS_NAMA[a.status]}</span>`).join('')}</div>` : '<p class="text-muted mb-0"><i class="bi bi-emoji-smile" aria-hidden="true"></i> Hadir di semua pertemuan.</p>'}</div>
      <div class="tile lg-6"><div class="panel-head"><h3 class="section-title">Sorotan dan tindak lanjut</h3></div>
        <ul class="rapor-list">${d.sorotan.map(x => `<li><i class="bi bi-star-fill text-warning" aria-hidden="true"></i><span>Menonjol pada ${formatTglPendek(x.tanggal)}: ${escapeHtml(x.materi)}</span></li>`).join('')}
          ${d.remedial ? `<li><i class="bi bi-arrow-repeat" aria-hidden="true"></i><span>Remedial ${formatTglPendek(d.remedial.tanggal)}: nilai ${formatDesimal(d.remedial.nilai)}${d.remedial.catatan ? ' · ' + escapeHtml(d.remedial.catatan) : ''}</span></li>` : ''}
          ${d.pengayaan ? `<li><i class="bi bi-rocket-takeoff" aria-hidden="true"></i><span>Pengayaan ${formatTglPendek(d.pengayaan.tanggal)}: nilai ${formatDesimal(d.pengayaan.nilai)}${d.pengayaan.catatan ? ' · ' + escapeHtml(d.pengayaan.catatan) : ''}</span></li>` : ''}
          ${(d.tugasBelum || []).map(t => `<li><i class="bi bi-exclamation-circle text-danger" aria-hidden="true"></i><span>Tugas belum dikumpulkan: <b>${escapeHtml(t.kode)} ${escapeHtml(t.judul)}</b>${t.catatan ? ' · ' + escapeHtml(t.catatan) : ''}</span></li>`).join('')}
          ${d.penyesuaian ? `<li><i class="bi bi-sliders" aria-hidden="true"></i><span>Penyesuaian kelas ${d.penyesuaian > 0 ? '+' : ''}${formatDesimal(d.penyesuaian)} poin sudah termasuk (berlaku sama untuk semua siswa).</span></li>` : ''}
          ${!d.sorotan.length && !d.remedial && !d.pengayaan && !(d.tugasBelum || []).length ? '<li class="text-muted">Belum ada sorotan dari jurnal mengajar, remedial, atau pengayaan.</li>' : ''}</ul></div>
      <div class="tile rapor-catatan"><div class="panel-head"><h3 class="section-title">Catatan guru</h3><span class="badge-st neutral no-print"><i class="bi bi-lock" aria-hidden="true"></i>Hanya terlihat oleh guru</span></div>
        <p class="mb-0">${d.siswa.catatan ? escapeHtml(d.siswa.catatan) : '<span class="text-muted">Belum ada catatan khusus.</span>'}</p></div></div>
    <footer class="rapor-ttd"><span>Gresik, ${formatTglPanjang(isoToday()).replace(/^[^,]+, /, '')}</span><span>Guru mata pelajaran</span><b>${escapeHtml(d.guru)}</b></footer></div>`;
  if (ka.labels.length) renderChart('raporLine', () => ({ type: 'line', data: { labels: ka.labels, datasets: [
      { label: 'Siswa', data: ka.siswa, borderColor: getCssVar('--chart-1'), backgroundColor: 'transparent', borderWidth: 2.5, tension: .35, pointRadius: 3, pointBackgroundColor: getCssVar('--chart-1') },
      { label: 'Rata-rata kelas', data: ka.kelas, borderColor: getCssVar('--text-secondary'), borderDash: [5, 4], borderWidth: 1.5, tension: .35, pointRadius: 0 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: getCssVar('--border-color') } }, x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 10 } } } } }));
  else showState('raporLineKosong', 'empty', { icon: 'bi-graph-up', title: 'Belum ada catatan keaktifan', text: 'Grafik muncul setelah keaktifan dicatat.' });
  const ct = kelasContoh(), komp = [['Tugas', n.tugas], ['UTS', n.uts], ['UAS', n.uas], ct ? ['Nilai', n.asli] : ['Akhir', n.akhir]];
  renderChart('raporBar', () => ({ type: 'bar', data: { labels: komp.map(x => x[0]), datasets: [{ data: komp.map(x => x[1]), backgroundColor: komp.map((x, i) => getCssVar(i === 3 ? ((ct ? n.asli >= d.kkm : n.tuntas) ? '--chart-2' : '--chart-5') : '--chart-1')), borderRadius: 8, maxBarThickness: 44 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { min: 0, max: 100, grid: { color: getCssVar('--border-color') } }, x: { grid: { display: false } } } },
    plugins: [{ id: 'kkm', afterDatasetsDraw(c) { const y = c.scales.y.getPixelForValue(d.kkm), ctx = c.ctx; ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = getCssVar('--danger'); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(c.chartArea.left, y); ctx.lineTo(c.chartArea.right, y); ctx.stroke(); ctx.restore(); } }] }));
  const sel = el('raporMapel'); if (sel) sel.onchange = () => openRapor(state.rapor.idSiswa, sel.value);
}
function cetakRapor() {
  if (!el('raporIsi')) return;
  document.body.classList.add('cetak-rapor');
  document.body.classList.toggle('rapor-tanpa-catatan', !el('raporCatatan').checked);
  const selesai = () => { document.body.classList.remove('cetak-rapor', 'rapor-tanpa-catatan'); window.removeEventListener('afterprint', selesai); };
  window.addEventListener('afterprint', selesai);
  setTimeout(() => { window.print(); setTimeout(selesai, 1500); }, 60);
}

/* ---------- 6 fitur) Catatan khusus siswa & 5) status nonaktif ---------- */
const _catatanKelas = {};
function tandaiCatatan(containerId) {
  const idKelas = state.pick.idKelas; if (!idKelas) return;
  callApi('getSiswaKelas', { idKelas }).then(rows => {
    (rows || []).forEach(s => { _catatanKelas[s.id] = s; });
    document.querySelectorAll(`#${containerId} tr[data-id]`).forEach(tr => {
      const s = _catatanKelas[tr.dataset.id], cell = tr.querySelector('.cell-title'); if (!s || !cell) return;
      const ada = cell.querySelector('.note-btn'); if (ada) ada.remove();
      if (!s.catatan) return;
      cell.insertAdjacentHTML('beforeend', `<button type="button" class="note-btn" data-action="catatan-siswa" data-id="${escapeHtml(s.id)}" aria-label="Catatan khusus ${escapeHtml(s.nama)}: ${escapeHtml(s.catatan)}" title="${escapeHtml(s.catatan)}"><i class="bi bi-sticky-fill" aria-hidden="true"></i></button>`);
    });
  }).catch(() => { });
}
function openCatatanSiswa(id) {
  const s = findBy(state.siswaKelas, id) || _catatanKelas[id]; if (!s) return;
  openFormModal({
    title: 'Catatan khusus ' + s.nama, saveLabel: 'Simpan catatan',
    bodyHtml: `<p class="text-muted small"><i class="bi bi-lock" aria-hidden="true"></i> Hanya terlihat oleh guru di aplikasi ini. Tidak ikut berkas unduhan rekap. Ikut rapor siswa hanya bila Bapak/Ibu memilihnya saat mencetak.</p>
      <label class="form-label" for="csIsi">Catatan</label>
      <textarea class="form-control" id="csIsi" rows="4" maxlength="1000" placeholder="Contoh: Perlu pendampingan membaca soal cerita; duduk di depan; tugas dibuat lebih pendek.">${escapeHtml(s.catatan || '')}</textarea>`,
    onSubmit: async (form, btn, m) => {
      setBusy(btn, true);
      try {
        const catatan = el('csIsi').value.trim(), r = await callApi('saveCatatanSiswa', { id: s.id, catatan });
        s.catatan = catatan; if (_catatanKelas[s.id]) _catatanKelas[s.id].catatan = catatan;
        m.hide(); showToast(r && r.__antre ? 'Catatan disimpan di HP' : 'Catatan disimpan', s.nama, 'success');
        if (state.current === 'kelasMapel') loadKelasDetail(); else ['tableAbsensi', 'tableKeaktifan', 'tableNilai'].forEach(c => { if (el(c)) tandaiCatatan(c); });
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}
function openStatusSiswa(id) {
  const s = findBy(state.siswaKelas, id); if (!s) return;
  if (s.aktif === false) {
    return confirmDialog({ title: `Aktifkan lagi ${s.nama}?`, message: 'Siswa kembali muncul di absensi, keaktifan, dan nilai kelas ini.', confirmLabel: 'Aktifkan', danger: false }).then(async ok => {
      if (!ok) return;
      try { await callApi('setStatusSiswa', { id: s.id, status: 'aktif' }, { sesudah: [['getKelasMapel', {}], ['getSiswaKelas', { idKelas: state.selectedKelas }]] }); showToast('Siswa aktif lagi', s.nama, 'success'); loadKelasMapel(); } catch (e) { handleWriteError(e); }
    });
  }
  openFormModal({
    title: 'Nonaktifkan ' + s.nama, saveLabel: 'Nonaktifkan',
    bodyHtml: `<p class="text-muted small">Siswa tidak muncul lagi di absensi, keaktifan, dan nilai. Riwayatnya tetap ada di rekap dan rapor, dan bisa diaktifkan lagi kapan saja.</p>
      <label class="form-label" for="nsAlasan">Alasan</label>
      <select class="form-select mb-2" id="nsPilih"><option>Pindah sekolah</option><option>Pindah kelas</option><option>Keluar / mengundurkan diri</option><option value="">Lainnya…</option></select>
      <input class="form-control" id="nsAlasan" maxlength="80" value="Pindah sekolah" aria-describedby="nsHelp"><div class="form-text" id="nsHelp">Tampil di daftar siswa kelas.</div>`,
    onSubmit: async (form, btn, m) => {
      const alasan = el('nsAlasan').value.trim();
      if (!alasan) { setFieldError(el('nsAlasan'), 'Tulis alasan singkat.'); return; }
      setBusy(btn, true);
      try { await callApi('setStatusSiswa', { id: s.id, status: 'nonaktif', alasan }, { sesudah: [['getKelasMapel', {}], ['getSiswaKelas', { idKelas: state.selectedKelas }]] }); m.hide(); showToast('Siswa dinonaktifkan', `${s.nama} · ${alasan}`, 'success'); loadKelasMapel(); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  el('nsPilih').onchange = e => { el('nsAlasan').value = e.target.value; if (!e.target.value) el('nsAlasan').focus(); };
}

/* ---------- Rekap → tab Jurnal ---------- */
function loadRekapJurnal() {
  const box = el('tableRekap'); if (!state.pick.idKelas) return;
  showLoading('tableRekap', 'list', 4);
  callApi('getDaftarJurnal', rekapParams()).then(d => {
    box.removeAttribute('aria-busy');
    el('rekapExportCount').innerHTML = `Jurnal: <b>${formatAngka(d.jurnal.length)} pertemuan</b>`;
    if (!d.jurnal.length) return showState('tableRekap', 'empty', { icon: 'bi-book', title: 'Belum ada jurnal di rentang ini', text: 'Jurnal ditulis di halaman Absensi, di bawah daftar siswa.', actionLabel: 'Buka Absensi', actionIcon: 'bi-clipboard-check', onAction: () => navigateTo('absensi') });
    box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover tbl-teks">
      <thead><tr><th>Tanggal</th><th>Materi</th><th>Kegiatan</th><th>Catatan kelas</th><th>Siswa menonjol</th></tr></thead>
      <tbody>${d.jurnal.map(j => `<tr><td class="cell-title" data-label="Tanggal"><span class="cell-main">${formatTglPanjang(j.tanggal)}</span></td>
        <td data-label="Materi">${escapeHtml(j.materi)}</td><td data-label="Kegiatan">${escapeHtml(j.kegiatan || '–')}</td><td data-label="Catatan">${escapeHtml(j.catatan || '–')}</td>
        <td data-label="Menonjol">${j.namaMenonjol.length ? j.namaMenonjol.map(n => `<span class="badge-st i">${escapeHtml(n)}</span>`).join(' ') : '–'}</td></tr>`).join('')}</tbody></table></div></div>`;
  }).catch(err => handleLoadError('tableRekap', err, loadRekapJurnal));
}

/* ---------- 1, 3, 4, 6) Pengaturan → Data & semester ---------- */
function loadPemeliharaan() {
  if (!el('pemeliharaanBody')) return;
  if (!el('pemeliharaanBody').dataset.loaded) showLoading('pemeliharaanBody', 'form', 4);
  Promise.all([callApi('getPemeliharaan', {}, { ttl: 5000 }), callApi('getDataContoh').catch(() => ({ ada: false }))])
    .then(([d, c]) => { d.contoh = c; renderPemeliharaan(d); }).catch(err => handleLoadError('pemeliharaanBody', err, loadPemeliharaan));
}
function renderPemeliharaan(d) {
  state.pemeliharaan = d;
  const box = el('pemeliharaanBody'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  const c = d.contoh || { ada: false };
  box.innerHTML = `<div class="bento">
    <div class="tile contoh-tile${c.ada ? ' is-on' : ''}"><div class="panel-head"><div><h3 class="section-title">Data contoh untuk latihan</h3>
      <p class="panel-sub">${c.ada ? `<b>${escapeHtml(c.namaKelas)}</b> · ${formatAngka(c.jumlahSiswa)} siswa · bisa diubah seperti data biasa` : '1 kelas berisi 30 siswa, lengkap dengan absensi S/I/A, keaktifan, nilai, remedial, dan jurnal.'}</p></div>
      <span class="row-icon purple" aria-hidden="true"><i class="bi bi-magic"></i></span></div>
      <p class="small text-muted mb-3">${c.ada ? 'Pakai untuk mencoba fitur atau menjelaskan aturan penilaian kepada siswa di depan kelas. Bila sudah selesai, hapus sekaligus: data kelas lain tidak tersentuh.' : 'Cocok untuk berlatih dan untuk menjelaskan cara penilaian kepada siswa sebelum memakai data asli. Bisa dihapus sekaligus kapan saja.'}</p>
      <div class="tile-foot d-flex flex-wrap gap-2">${c.ada
        ? `<button type="button" class="btn btn-secondary" data-action="buka-contoh" data-kelas="${escapeHtml(c.idKelas)}" data-mapel="${escapeHtml(c.idMapel)}"><i class="bi bi-box-arrow-up-right" aria-hidden="true"></i> Buka kelas contoh</button>
           <button type="button" class="btn btn-danger" data-action="hapus-contoh"><i class="bi bi-trash" aria-hidden="true"></i> Hapus semua data contoh</button>`
        : `<button type="button" class="btn btn-primary" data-action="buat-contoh"><i class="bi bi-magic" aria-hidden="true"></i> Buat data contoh</button>`}</div></div>
    <div class="tile lg-6"><div class="panel-head"><div><h3 class="section-title">Cadangan database</h3><p class="panel-sub">Salinan lengkap di folder Drive "Cadangan". Disimpan ${CADANGAN_TAMPIL} terbaru.</p></div><span class="row-icon" aria-hidden="true"><i class="bi bi-shield-check"></i></span></div>
      <div class="form-check form-switch"><input class="form-check-input" type="checkbox" role="switch" id="cadOto" ${d.cadanganOtomatis ? 'checked' : ''}>
        <label class="form-check-label" for="cadOto">Cadangan otomatis tiap Minggu ±21.00</label></div>
      <p class="small text-muted mt-1 mb-3">${d.cadanganTerakhir ? 'Terakhir: ' + escapeHtml(d.cadanganTerakhir) : 'Belum pernah dicadangkan.'}${d.cadanganOtomatis && !d.pemicuTerpasang ? ' · <span class="text-danger">Pemicu belum terpasang, matikan lalu nyalakan lagi.</span>' : ''}</p>
      <ul class="list-rows cad-list mb-3">${d.cadangan.slice(0, 4).map(c => `<li><span class="lr-icon"><i class="bi bi-file-earmark-spreadsheet" aria-hidden="true"></i></span>
        <div class="lr-main"><b>${escapeHtml(c.dibuat)}</b><small>${escapeHtml(c.nama.replace(/^Cadangan REKAPIN \S+ \S+ ?/, '') || 'cadangan')}</small></div>
        <span class="cad-aksi"><a class="btn btn-secondary btn-sm" href="${escapeHtml(c.url)}" target="_blank" rel="noopener">Buka</a>
        <button type="button" class="btn btn-secondary btn-sm" data-action="pulihkan" data-id="${escapeHtml(c.id)}">Pulihkan</button></span></li>`).join('') || '<li class="text-muted small">Belum ada berkas cadangan.</li>'}</ul>
      <div class="tile-foot"><button type="button" class="btn btn-primary" data-action="cadangkan"><i class="bi bi-cloud-arrow-down" aria-hidden="true"></i> Buat cadangan sekarang</button></div></div>
    <div class="tile lg-6"><div class="panel-head"><div><h3 class="section-title">Tutup semester</h3><p class="panel-sub">Sekarang: <b>${escapeHtml(d.semester.nama)}</b> sejak ${formatTglPendek(d.semester.mulai)}</p></div><span class="row-icon purple" aria-hidden="true"><i class="bi bi-archive"></i></span></div>
      <p class="small text-muted">Database disalin utuh ke folder "Arsip semester", lalu absensi, keaktifan, nilai, jurnal, remedial, dan jadwal dikosongkan. Kelas dan siswa aktif tetap ada.
        Data sekarang: ${formatAngka(d.jumlah.absensi)} absensi · ${formatAngka(d.jumlah.nilai)} nilai · ${formatAngka(d.jumlah.jurnal)} jurnal.</p>
      <div class="row g-3"><div class="col-md-7"><label class="form-label" for="tsNama">Semester baru</label><input class="form-control" id="tsNama" maxlength="80" value="${escapeHtml(d.usulan.nama)}"></div>
        <div class="col-md-5"><label class="form-label" for="tsMulai">Mulai</label><input class="form-control" type="date" id="tsMulai" value="${escapeHtml(d.usulan.mulai)}"></div>
        <div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" id="tsKosong" ${d.usulan.tahunAjaranBaru ? 'checked' : ''}>
          <label class="form-check-label" for="tsKosong">Tahun ajaran baru: kosongkan juga kelas dan siswa (impor ulang dari Excel)</label></div></div></div>
      <div class="tile-foot"><button type="button" class="btn btn-danger" data-action="tutup-semester"><i class="bi bi-archive" aria-hidden="true"></i> Tutup semester…</button></div></div>
    <div class="tile lg-6"><div class="panel-head"><div><h3 class="section-title">Segarkan data</h3><p class="panel-sub">Pakai setelah mengedit langsung di Google Sheets.</p></div><span class="row-icon green" aria-hidden="true"><i class="bi bi-arrow-clockwise"></i></span></div>
      <p class="small text-muted">Aplikasi menyimpan salinan data agar cepat. Perubahan yang dibuat langsung di Google Sheets baru terlihat setelah tombol ini ditekan (atau otomatis paling lama 1 jam).</p>
      <div class="tile-foot"><button type="button" class="btn btn-secondary" data-action="segarkan-data"><i class="bi bi-arrow-clockwise" aria-hidden="true"></i> Segarkan data sekarang</button></div></div>
    <div class="tile lg-6"><div class="panel-head"><div><h3 class="section-title">Uji impor dan unduh</h3><p class="panel-sub">Memastikan layanan Google untuk Excel dan PDF siap.</p></div><span class="row-icon yellow" aria-hidden="true"><i class="bi bi-clipboard2-pulse"></i></span></div>
      <div id="ujiHasil"><p class="small text-muted">Membuat berkas uji kecil, mengunduhnya sebagai Excel dan PDF, lalu membacanya kembali. Berkas uji langsung dibuang. ±20 detik.</p></div>
      <div class="tile-foot"><button type="button" class="btn btn-secondary" data-action="uji-layanan"><i class="bi bi-play-circle" aria-hidden="true"></i> Jalankan uji</button></div></div>
    ${d.arsip.length ? `<div class="tile"><div class="panel-head"><h3 class="section-title">Arsip semester</h3></div><ul class="list-rows">${d.arsip.map(a => `<li><span class="lr-icon"><i class="bi bi-archive" aria-hidden="true"></i></span>
      <div class="lr-main"><b>${escapeHtml(a.semester)}</b><small>${formatTglPendek(a.dari)} – ${formatTglPendek(a.sampai)} · diarsipkan ${escapeHtml(String(a.dibuat).slice(0, 10))}</small></div>
      <a class="btn btn-secondary btn-sm" href="${escapeHtml(a.url)}" target="_blank" rel="noopener">Buka di Sheets</a></li>`).join('')}</ul></div>` : ''}
  </div>`;
  el('cadOto').onchange = async e => {
    const aktif = e.target.checked;
    try { await callApi('aturCadanganOtomatis', { aktif }); showToast(aktif ? 'Cadangan otomatis aktif' : 'Cadangan otomatis mati', aktif ? 'Tiap Minggu ±21.00' : '', 'success'); loadPemeliharaan(); }
    catch (err) { e.target.checked = !aktif; handleWriteError(err); }
  };
}
const CADANGAN_TAMPIL = 8;
async function jalankanUjiLayanan(btn) {
  setBusy(btn, true); showLoading('ujiHasil', 'list', 3);
  try {
    const r = await callApi('ujiLayanan', {}, { batasMs: 120000 });
    el('ujiHasil').removeAttribute('aria-busy');
    el('ujiHasil').innerHTML = `<ul class="uji-list">${r.langkah.map(l => `<li class="${l.ok ? 'ok' : 'bad'}"><i class="bi ${l.ok ? 'bi-check-circle-fill' : 'bi-x-circle-fill'}" aria-hidden="true"></i><span><b>${escapeHtml(l.nama)}</b><small>${escapeHtml(l.pesan)} · ${(l.ms / 1000).toFixed(1)} dtk</small></span></li>`).join('')}</ul>`;
    showToast(r.semuaOk ? 'Impor dan unduh siap dipakai' : 'Ada langkah yang gagal', r.semuaOk ? 'Semua langkah berhasil.' : 'Baca pesan bertanda merah.', r.semuaOk ? 'success' : 'danger');
  } catch (e) { handleLoadError('ujiHasil', e, () => jalankanUjiLayanan(btn)); } finally { setBusy(btn, false); }
}
async function tutupSemesterUI() {
  const d = state.pemeliharaan, nama = el('tsNama').value.trim(), mulai = el('tsMulai').value, kosong = el('tsKosong').checked;
  if (!nama || !mulai) return showToast('Lengkapi semester baru', 'Isi nama dan tanggal mulai.', 'warning');
  let token = null;
  openFormModal({
    title: 'Tutup ' + d.semester.nama + '?', saveLabel: 'Tutup semester',
    bodyHtml: `<div class="info-note warn"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><p class="mb-0">Absensi, keaktifan, nilai, jurnal, remedial, dan jadwal semester ini dikosongkan dari aplikasi${kosong ? ', <b>termasuk semua kelas dan siswa</b>' : ''}. Salinan lengkapnya disimpan di folder Drive "Arsip semester" dan cadangan dibuat lebih dulu.</p></div>
      <p class="mt-3 mb-2">Semester baru: <b>${escapeHtml(nama)}</b>, mulai ${formatTglPanjang(mulai)}.</p>
      <label class="form-label" for="tsKonf">Ketik <b>${escapeHtml(d.semester.nama)}</b> untuk melanjutkan</label>
      <input class="form-control" id="tsKonf" autocomplete="off">`,
    onSubmit: async (form, btn, m) => {
      if (el('tsKonf').value.trim().toLowerCase() !== d.semester.nama.trim().toLowerCase()) { setFieldError(el('tsKonf'), 'Nama semester belum sama.'); return; }
      setBusy(btn, true);
      try {
        await callApi('buatCadangan', {}, { batasMs: 120000 });
        const r = await callApi('tutupSemester', { semesterBaru: nama, mulaiBaru: mulai, kosongkanKelas: kosong, konfirmasi: el('tsKonf').value.trim() }, { batasMs: 180000 });
        m.hide(); Data.hapusSemua();
        showToast('Semester ditutup', `${r.arsip.nama} tersimpan. Sekarang ${r.semesterBaru}. Unggah jadwal semester baru.`, 'success');
        state.setTab = 'jadwal'; navigateTo('pengaturan', { force: true }); loadSettings();
        const c = await callApi('getAllConfig'); applyConfig(c);
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}
async function pulihkanUI(id) {
  const c = (state.pemeliharaan.cadangan || []).find(x => x.id === id); if (!c) return;
  openFormModal({
    title: 'Pulihkan dari cadangan?', saveLabel: 'Pulihkan',
    bodyHtml: `<p>Data aplikasi diganti dengan isi cadangan <b>${escapeHtml(c.dibuat)}</b>. Database sekarang dicadangkan dulu dan tidak dihapus.</p>
      <label class="form-label" for="pkKonf">Ketik <b>PULIHKAN</b> untuk melanjutkan</label><input class="form-control" id="pkKonf" autocomplete="off">`,
    onSubmit: async (form, btn, m) => {
      setBusy(btn, true);
      try { const r = await callApi('pulihkanCadangan', { id, konfirmasi: el('pkKonf').value.trim() }, { batasMs: 120000 }); m.hide(); Data.hapusSemua(); showToast('Data dipulihkan', r.dipulihkan, 'success'); navigateTo('dashboard', { force: true }); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}

/* ---------- v1.4 Kolom tugas & penyesuaian kelas ---------- */
const nilKey = () => ({ idKelas: state.pick.idKelas, idMapel: state.pick.idMapel });
function cegahBelumSimpan() {
  if (!state.nilai.dirty) return false;
  showToast('Simpan nilai dulu', 'Ada perubahan nilai yang belum disimpan. Tekan Simpan nilai, lalu ulangi.', 'warning');
  return true;
}
function openTugasForm(t = null) {
  if (cegahBelumSimpan()) return;
  openFormModal({
    title: t ? 'Ubah tugas ' + t.kode : 'Tambah kolom tugas', saveLabel: t ? 'Simpan' : 'Tambah tugas',
    bodyHtml: `<div class="row g-3">
      <div class="col-md-8"><label class="form-label" for="tgJudul">Judul tugas</label><input class="form-control" id="tgJudul" maxlength="60" value="${escapeHtml(t ? t.judul : '')}" placeholder="Contoh: LKS Bilangan Bulat"></div>
      <div class="col-md-4"><label class="form-label" for="tgTgl">Tanggal diberikan</label><input class="form-control" type="date" id="tgTgl" value="${escapeHtml(t ? t.tanggal : isoToday())}"></div>
      ${pilihTPTugas(t)}
      <div class="col-12"><label class="form-label" for="tgCatatan">Catatan <span class="text-muted">(tugas itu apa)</span></label>
        <textarea class="form-control" id="tgCatatan" rows="3" maxlength="300" placeholder="Contoh: LKS hal. 12–14 nomor 1–10, dikumpulkan hari Senin">${escapeHtml(t ? t.catatan : '')}</textarea>
        <div class="form-text">Catatan ini muncul saat siswa bertanya tugas apa yang belum ia kumpulkan.</div></div></div>
      ${t ? '' : '<p class="info-note mt-3 mb-0"><i class="bi bi-info-circle" aria-hidden="true"></i><span>Nilai tugas siswa = rata-rata semua kolom tugas yang sudah dinilai. Tugas yang belum dikumpulkan dihitung 0. Kolom yang belum dinilai sama sekali belum dihitung.</span></p>'}`,
    onSubmit: async (form, btn, m) => {
      const judul = el('tgJudul').value.trim();
      if (!judul) { setFieldError(el('tgJudul'), 'Isi judul tugas.'); return; }
      setBusy(btn, true);
      try {
        await callApi('saveTugas', { ...nilKey(), id: t ? t.id : null, judul, catatan: el('tgCatatan').value.trim(), tanggal: el('tgTgl').value, ...(el('tgTP') ? { idTP: el('tgTP').value } : {}) }, { sesudah: [['getNilai', nilKey()]] });
        m.hide(); showToast(t ? 'Tugas diubah' : 'Kolom tugas ditambahkan', judul, 'success'); loadNilai();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}
function lihatTugas(id) {
  const t = state.nilai.tugasList.find(x => x.id === id); if (!t) return;
  const sudahDinilai = tugasDinilai().some(x => x.id === id);
  const belum = state.nilai.siswa.filter(sw => sw.tugasNilai[id] == null), susulan = state.nilai.siswa.filter(sw => susulanTugas(sw.tugasNilai[id]));
  const terkunci = !!state.nilai.terkunci;
  openFormModal({
    title: `${t.kode} · ${t.judul}`, hideFooter: true,
    bodyHtml: `<p class="mb-1">${t.catatan ? escapeHtml(t.catatan) : '<span class="text-muted">Belum ada catatan.</span>'}</p>
      <p class="small text-muted">${t.tanggal ? 'Diberikan ' + formatTglPanjang(t.tanggal) + ' · ' : ''}${state.nilai.siswa.length - belum.length - susulan.length} dari ${state.nilai.siswa.length} siswa sudah dinilai${susulan.length ? ` · ${susulan.length} susulan` : ''}</p>
      <h4 class="sub-title mt-3">${sudahDinilai ? `Belum mengumpulkan (${belum.length})` : 'Belum ada siswa yang dinilai'}</h4>
      ${sudahDinilai ? (belum.length ? `<div class="chip-wrap">${belum.map(sw => `<span class="badge-st a">${escapeHtml(sw.nama)}</span>`).join('')}</div>
        ${terkunci ? '' : `<p class="small text-muted mt-2 mb-1">Sakit atau izin saat tugas diberikan? Tandai susulan agar tidak dihitung 0:</p>
        <div class="chip-wrap">${belum.map(sw => `<button type="button" class="btn btn-secondary btn-sm btn-susulan" data-susulan="${escapeHtml(sw.id)}" data-tugas-id="${escapeHtml(id)}"><i class="bi bi-bandaid" aria-hidden="true"></i> ${escapeHtml(sw.nama.split(' ')[0])} susulan</button>`).join('')}</div>`}` : '<p class="text-muted small mb-0"><i class="bi bi-emoji-smile" aria-hidden="true"></i> Semua siswa sudah mengumpulkan.</p>')
        : '<p class="text-muted small mb-0">Tugas ini belum masuk rata-rata sampai ada nilai pertama yang diisi.</p>'}
      <div class="d-flex flex-wrap gap-2 justify-content-end mt-4">
        <button type="button" class="btn btn-secondary" data-action="hapus-tugas" data-id="${escapeHtml(t.id)}"><i class="bi bi-trash" aria-hidden="true"></i> Hapus kolom</button>
        <button type="button" class="btn btn-primary" data-action="ubah-tugas" data-id="${escapeHtml(t.id)}"><i class="bi bi-pencil" aria-hidden="true"></i> Ubah</button></div>`
  });
}
function tugasBelumModal(idSiswa) {
  const sw = state.nilai.siswa.find(x => x.id === idSiswa); if (!sw) return;
  const belum = tugasBelumSiswa(sw);
  openFormModal({
    title: 'Tugas belum dikumpulkan', hideFooter: true,
    bodyHtml: `<p class="mb-3"><b>${escapeHtml(sw.nama)}</b> · rata-rata tugas sekarang <b>${formatDesimal(rataTugasSiswa(sw) ?? 0)}</b></p>
      ${belum.length ? `<ul class="belum-list">${belum.map(t => `<li><span class="tugas-kode">${escapeHtml(t.kode)}</span><div><b>${escapeHtml(t.judul)}</b>${t.catatan ? `<small>${escapeHtml(t.catatan)}</small>` : ''}${t.tanggal ? `<small>Diberikan ${formatTglPendek(t.tanggal)}</small>` : ''}</div>${state.nilai.terkunci ? '' : `<button type="button" class="btn btn-secondary btn-sm btn-susulan ms-auto" data-susulan="${escapeHtml(sw.id)}" data-tugas-id="${escapeHtml(t.id)}" aria-label="Tandai ${escapeHtml(t.kode)} susulan untuk ${escapeHtml(sw.nama)}"><i class="bi bi-bandaid" aria-hidden="true"></i> Susulan</button>`}</li>`).join('')}</ul>
        <p class="small text-muted mt-3 mb-0">Selama belum dikumpulkan, tiap tugas ini dihitung 0. Sakit atau izin? Tekan <b>Susulan</b> agar tidak dihitung sampai nilainya diisi.</p>` : '<p class="text-muted mb-0">Semua tugas sudah dikumpulkan.</p>'}`
  });
}
function openPenyesuaian() {
  if (cegahBelumSimpan()) return;
  const pj = state.nilai.penyesuaian || { poin: 0, alasan: '', riwayat: [] };
  openFormModal({
    title: 'Penyesuaian nilai satu kelas', saveLabel: 'Terapkan ke semua siswa',
    bodyHtml: `<p class="info-note"><i class="bi bi-shield-check" aria-hidden="true"></i><span>Adil untuk semua: poin yang sama ditambahkan ke (atau dikurangi dari) <b>nilai asli setiap siswa</b> di kelas ini, lalu aturan KKM dan katrol dihitung ulang. Urutan siswa tidak berubah. Siswa yang nilai aslinya menjadi ≥ KKM otomatis tuntas. Bila ada nilai yang akan melewati 100, poin untuk <b>semua</b> siswa dikurangi sampai nilai tertinggi tepat 100.</span></p>
      <div class="row g-3 mt-1">
        <div class="col-md-5"><label class="form-label" for="pjPoin">Poin (−20 sampai +20)</label>
          <div class="stepper"><button type="button" class="btn btn-secondary" data-step="-1" aria-label="Kurangi 1">−</button>
            <input class="form-control text-center" id="pjPoin" inputmode="decimal" value="${pj.poin || 0}">
            <button type="button" class="btn btn-secondary" data-step="1" aria-label="Tambah 1">+</button></div></div>
        <div class="col-md-7"><label class="form-label" for="pjAlasan">Alasan</label><input class="form-control" id="pjAlasan" maxlength="200" value="${escapeHtml(pj.alasan || '')}" placeholder="Contoh: Soal UAS terlalu sulit"></div></div>
      <p class="small text-muted mt-2 mb-0">Isi 0 untuk mengembalikan semua nilai seperti semula. Alasan tercatat di rekap dan berkas unduhan.</p>
      ${(pj.riwayat || []).length ? `<h4 class="sub-title mt-4">Riwayat</h4><ul class="riwayat-list">${pj.riwayat.slice(0, 6).map(r => `<li><b>${r.poin > 0 ? '+' : ''}${formatDesimal(r.poin)}</b> <span>${escapeHtml(r.alasan || 'dikembalikan ke 0')}</span><small>${escapeHtml(String(r.waktu).slice(0, 16))}</small></li>`).join('')}</ul>` : ''}`,
    onSubmit: async (form, btn, m) => {
      const v = Number(String(el('pjPoin').value).replace(',', '.')), alasan = el('pjAlasan').value.trim();
      if (!Number.isFinite(v) || v < -20 || v > 20) { setFieldError(el('pjPoin'), 'Isi −20 sampai +20.'); return; }
      if (v !== 0 && alasan.length < 3) { setFieldError(el('pjAlasan'), 'Tulis alasan singkat.'); return; }
      setBusy(btn, true);
      try {
        const r = await callApi('savePenyesuaian', { ...nilKey(), poin: v, alasan }, { sesudah: [['getNilai', nilKey()]] });
        const ef = r.efektif ?? v;
        m.hide(); showToast(v === 0 ? 'Penyesuaian dikembalikan ke 0' : `Semua siswa ${ef > 0 ? 'naik' : ef < 0 ? 'turun' : 'tetap,'} ${formatDesimal(Math.abs(ef))} poin`,
          ef !== v ? `Diminta ${formatDesimal(v)}, dibatasi agar nilai tertinggi tepat ${v > 0 ? '100' : '0'}.` : 'Nilai akhir dihitung ulang.', ef !== v ? 'warning' : 'success');
        state.nilai.penyesuaian = r; loadNilai();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  document.querySelectorAll('#formModalBody [data-step]').forEach(b => b.onclick = () => {
    const i = el('pjPoin'), v = Number(String(i.value).replace(',', '.')) || 0;
    i.value = Math.max(-20, Math.min(20, Math.round(v + Number(b.dataset.step))));
  });
}

async function openModeKatrol() {
  if (cegahBelumSimpan()) return;
  const pj = state.nilai.penyesuaian || {}, tuntas = pj.modeKatrol === 'tuntas';
  openFormModal({
    title: 'Mode katrol kelas ini', saveLabel: 'Terapkan',
    bodyHtml: `<div class="mode-pilih" role="radiogroup" aria-label="Mode katrol">
        <label class="mode-opt"><input type="radio" name="mkMode" value="adil" ${tuntas ? '' : 'checked'}><span><b>Adil</b> (bawaan)<small>Siswa di bawah KKM dikatrol ke batas bawah–KKM−1 dan belum tuntas. Siswa tuntas memakai nilai aslinya.</small></span></label>
        <label class="mode-opt"><input type="radio" name="mkMode" value="tuntas" ${tuntas ? 'checked' : ''}><span><b>Rentang nilai khusus</b><small>Untuk kelas yang diminta nilai terendah dan tertinggi tertentu. Siswa dengan nilai asli terendah mendapat "nilai terendah", yang tertinggi mendapat "nilai tertinggi", yang lain di antaranya. Urutan siswa tetap. Bila nilai terendah ≥ KKM, semua tuntas; bila di bawah KKM, siswa yang hasilnya &lt; KKM tetap remidi.</small></span></label></div>
      <div class="d-flex flex-wrap gap-2 mt-3"><span class="small text-muted align-self-center">Pilihan cepat:</span>
        ${[['KKM', 95, 'Semua tuntas'], [70, 95, '70–95'], [70, 90, '70–90'], [75, 90, '75–90']].map(x => `<button type="button" class="chip" data-mk-min="${x[0]}" data-mk-max="${x[1]}">${x[2]}</button>`).join('')}</div>
      <div class="row g-3 mt-1" id="mkRentang">
        <div class="col-6"><label class="form-label" for="mkMin">Nilai terendah</label><input class="form-control" id="mkMin" inputmode="numeric" value="${pj.katrolMin ?? ''}" placeholder="KKM"></div>
        <div class="col-6"><label class="form-label" for="mkMax">Nilai tertinggi</label><input class="form-control" id="mkMax" inputmode="numeric" value="${pj.katrolMax ?? ''}" placeholder="Batas atas"></div></div>
      <h4 class="sub-title mt-4">Pratinjau</h4><div id="mkPratinjau" aria-live="polite"></div>`,
    onSubmit: async (form, btn, m) => {
      const mode = form.querySelector('input[name=mkMode]:checked').value;
      setBusy(btn, true);
      try {
        const r = await callApi('saveModeKatrol', { ...nilKey(), mode, min: el('mkMin').value.trim(), max: el('mkMax').value.trim() }, { sesudah: [['getNilai', nilKey()]] });
        m.hide(); showToast(mode === 'tuntas' ? `Rentang nilai ${r.min}–${r.max} aktif` : 'Kembali ke mode adil', mode === 'tuntas' ? 'Urutan siswa tetap.' : 'Nilai akhir dihitung ulang.', 'success'); loadNilai();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  const form = el('formModalBody');
  const tampil = debounce(async () => {
    const mode = form.querySelector('input[name=mkMode]:checked').value;
    el('mkRentang').hidden = mode !== 'tuntas';
    showLoading('mkPratinjau', 'table', 3);
    try {
      const d = await callApi('previewModeKatrol', { ...nilKey(), min: el('mkMin').value.trim(), max: el('mkMax').value.trim() });
      const box = el('mkPratinjau'); box.removeAttribute('aria-busy');
      if (!d.siswa.length) { box.innerHTML = '<p class="text-muted small">Belum ada siswa yang nilainya lengkap.</p>'; return; }
      if (!el('mkMin').value) el('mkMin').placeholder = d.min; if (!el('mkMax').value) el('mkMax').placeholder = d.max;
      box.innerHTML = `<div class="table-card"><div class="table-responsive mk-scroll"><table class="table mb-0 tbl-teks mk-tabel"><thead><tr><th>Siswa</th><th class="num">Nilai asli</th><th class="num">Mode adil</th><th class="num">Rentang khusus</th></tr></thead>
        <tbody>${d.siswa.map(x => `<tr class="${mode === 'tuntas' ? 'pilih-tuntas' : 'pilih-adil'}"><td class="cell-title" data-label="Siswa"><span class="cell-main fw-normal">${escapeHtml(x.nama)}</span></td><td class="num" data-label="Nilai asli">${formatDesimal(x.nilaiAsli)}</td>
          <td class="num col-adil" data-label="Mode adil"><span class="grade-pill ${x.tuntasAdil ? 'tuntas' : 'katrol'}">${formatDesimal(x.akhirAdil)}</span></td>
          <td class="num col-tuntas" data-label="Rentang khusus"><span class="grade-pill ${x.tuntasRentang === false ? 'katrol' : x.nilaiAsli < d.kkm ? 'tuntas-katrol' : 'tuntas'}">${formatDesimal(x.akhirTuntas)}</span></td></tr>`).join('')}</tbody></table></div></div>`;
    } catch (e) { handleLoadError('mkPratinjau', e, tampil); }
  }, 350);
  form.addEventListener('change', tampil); el('mkMin').addEventListener('input', tampil); el('mkMax').addEventListener('input', tampil);
  form.querySelectorAll('[data-mk-min]').forEach(b => b.onclick = () => {
    form.querySelector('input[name=mkMode][value=tuntas]').checked = true;
    el('mkMin').value = b.dataset.mkMin === 'KKM' ? '' : b.dataset.mkMin; el('mkMax').value = b.dataset.mkMax; tampil();
  });
  tampil();
}

/* ---------- v1.5 ABK, kunci nilai, riwayat, impor nilai ---------- */
function pasangKunci(boxId, t) {
  const box = el(boxId); if (!box) return;
  box.classList.toggle('is-terkunci', !!t);
  const lama = box.querySelector(':scope > .kunci-banner'); if (lama) lama.remove();
  if (!t) return;
  box.insertAdjacentHTML('afterbegin', `<div class="kunci-banner"><i class="bi bi-lock-fill" aria-hidden="true"></i><span><b>Nilai kelas ini dikunci</b>${t !== 'ya' ? ' sejak ' + escapeHtml(String(t).slice(0, 16)) : ''}. Absensi dan keaktifan tidak bisa diubah. Buka kunci di halaman Nilai.</span></div>`);
  box.querySelectorAll('.table-card input, .table-card button, .abs-pilih-hp input').forEach(i => { i.disabled = true; });
}
{ const asal = renderAbsensi; renderAbsensi = d => { asal(d); pasangKunci('tableAbsensi', d && d.terkunci); if (d && d.terkunci) el('bulkBar').classList.remove('show'); }; }
{ const asal = renderKeaktifan; renderKeaktifan = d => { asal(d); pasangKunci('tableKeaktifan', d && d.terkunci); const b = el('btnAcak'); if (b) b.disabled = !!(d && d.terkunci); }; }

function openAbkSiswa(id) {
  const s = findBy(state.siswaKelas, id); if (!s) return;
  openFormModal({
    title: 'Penilaian khusus · ' + s.nama, saveLabel: 'Simpan',
    bodyHtml: `<p class="text-muted small"><i class="bi bi-lock" aria-hidden="true"></i> Untuk siswa ABK atau siswa dengan kebutuhan khusus. Hanya terlihat oleh guru: tidak ada kata "ABK" di rapor atau tampilan siswa.</p>
      <div class="form-check form-switch mb-3"><input class="form-check-input" type="checkbox" role="switch" id="abkAktif" ${s.kkmKhusus != null ? 'checked' : ''}>
        <label class="form-check-label" for="abkAktif">Pakai KKM khusus untuk siswa ini</label></div>
      <div id="abkIsi" ${s.kkmKhusus != null ? '' : 'hidden'}><label class="form-label" for="abkKkm">KKM khusus</label>
        <input class="form-control" id="abkKkm" inputmode="numeric" value="${s.kkmKhusus ?? ''}" placeholder="Contoh: 60">
        <div class="form-text">Tuntas, katrol, dan remedial siswa ini dihitung dengan KKM ini. Rumus, bobot, penyesuaian kelas, dan rentang nilai tetap sama dengan teman sekelasnya.</div></div>`,
    onSubmit: async (form, btn, m) => {
      const aktif = el('abkAktif').checked, k = Number(el('abkKkm').value);
      if (aktif && !(k >= 1 && k <= 100)) { setFieldError(el('abkKkm'), 'Isi KKM 1–100.'); return; }
      setBusy(btn, true);
      try { await callApi('setPenilaianKhusus', { id: s.id, aktif, kkmKhusus: aktif ? k : null }, { sesudah: [['getKelasMapel', {}], ['getSiswaKelas', { idKelas: state.selectedKelas }]] }); m.hide(); showToast(aktif ? 'Penilaian khusus disimpan' : 'Penilaian khusus dihapus', s.nama + (aktif ? ' · KKM ' + k : ''), 'success'); loadKelasMapel(); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  el('abkAktif').onchange = e => { el('abkIsi').hidden = !e.target.checked; if (e.target.checked) el('abkKkm').focus(); };
}
async function kunciNilaiUI() {
  const t = state.nilai.terkunci;
  if (!t) {
    if (cegahBelumSimpan()) return;
    openFormModal({ title: 'Kunci nilai kelas ini?', saveLabel: 'Kunci nilai',
      bodyHtml: `<p>Setelah dikunci, nilai, tugas, remedial, penyesuaian, absensi, dan keaktifan kelas ini <b>tidak bisa diubah</b> sampai kuncinya dibuka. Cocok setelah nilai dikirim ke wali kelas atau rapor dicetak.</p>
        <label class="form-label" for="knAlasan">Keterangan <span class="text-muted">(opsional)</span></label><input class="form-control" id="knAlasan" maxlength="100" placeholder="Contoh: Nilai rapor sudah dikirim ke wali kelas">`,
      onSubmit: async (form, btn, m) => { setBusy(btn, true);
        try { await callApi('kunciNilai', { ...nilKey(), kunci: true, alasan: el('knAlasan').value.trim() }, { sesudah: [['getNilai', nilKey()]] }); m.hide(); showToast('Nilai dikunci', 'Kelas ini aman dari perubahan tidak sengaja.', 'success'); loadNilai(); }
        catch (e) { handleWriteError(e); } finally { setBusy(btn, false); } } });
    return;
  }
  openFormModal({ title: 'Buka kunci nilai?', saveLabel: 'Buka kunci',
    bodyHtml: `<p>Perubahan setelah kunci dibuka tercatat di <b>Riwayat perubahan</b>.</p>
      <label class="form-label" for="knAlasan">Alasan membuka</label><input class="form-control mb-3" id="knAlasan" maxlength="100" placeholder="Contoh: Koreksi nilai UAS">
      <label class="form-label" for="knKonf">Ketik <b>BUKA</b> untuk melanjutkan</label><input class="form-control" id="knKonf" autocomplete="off">`,
    onSubmit: async (form, btn, m) => {
      if (el('knKonf').value.trim().toUpperCase() !== 'BUKA') { setFieldError(el('knKonf'), 'Ketik BUKA.'); return; }
      setBusy(btn, true);
      try { await callApi('kunciNilai', { ...nilKey(), kunci: false, konfirmasi: 'BUKA', alasan: el('knAlasan').value.trim() }, { sesudah: [['getNilai', nilKey()]] }); m.hide(); showToast('Kunci dibuka', 'Nilai bisa diubah lagi.', 'success'); loadNilai(); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    } });
}
async function riwayatNilaiUI() {
  openFormModal({ title: 'Riwayat perubahan nilai', hideFooter: true,
    bodyHtml: `<label class="form-label" for="rwSiswa">Siswa</label>
      <select class="form-select mb-3" id="rwSiswa"><option value="">Semua (termasuk perubahan kelas)</option>${state.nilai.siswa.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.nama)}</option>`).join('')}</select>
      <div id="rwList" aria-live="polite"></div>` });
  const muat = async () => {
    showLoading('rwList', 'list', 4);
    try {
      const d = await callApi('getRiwayatNilai', { ...nilKey(), idSiswa: el('rwSiswa').value || undefined });
      const box = el('rwList'); box.removeAttribute('aria-busy');
      if (!d.riwayat.length) { box.innerHTML = '<p class="text-muted small mb-0">Belum ada perubahan tercatat. Riwayat mulai dicatat sejak versi 1.5.</p>'; return; }
      const fmt = v => v == null ? '–' : formatDesimal(v);
      box.innerHTML = `<ul class="riwayat-nilai">${d.riwayat.map(r => `<li><span class="rn-waktu">${escapeHtml(r.waktu.slice(0, 16))}</span>
        <div><b>${escapeHtml(r.nama)}</b> · ${escapeHtml(r.komponen)}${r.lama != null || r.baru != null ? ` <span class="rn-ubah">${fmt(r.lama)} → <b>${fmt(r.baru)}</b></span>` : ''}${r.keterangan ? `<small>${escapeHtml(r.keterangan)}</small>` : ''}</div></li>`).join('')}</ul>
        ${d.total > d.riwayat.length ? `<p class="small text-muted mt-2 mb-0">Menampilkan ${d.riwayat.length} dari ${d.total} perubahan terbaru.</p>` : ''}`;
    } catch (e) { handleLoadError('rwList', e, muat); }
  };
  el('rwSiswa').onchange = muat; muat();
}
function imporNilaiUI() {
  if (cegahBelumSimpan()) return;
  const TL = state.nilai.tugasList || [];
  let token = null;
  openFormModal({ title: 'Impor nilai dari Excel', saveLabel: 'Simpan nilai',
    bodyHtml: `<p class="text-muted small">Cocok untuk hasil CBT, Google Form/Quiz, atau rekap Excel. Siswa dicocokkan lewat <b>NISN</b> atau <b>nama</b>. Nilai seperti "8 / 10" otomatis menjadi 80.</p>
      <div class="row g-3">
        <div class="col-md-6"><label class="form-label" for="inTujuan">Masukkan ke</label><select class="form-select" id="inTujuan">
          <option value="uts">UTS</option><option value="uas">UAS</option>
          ${TL.length ? TL.map(t => `<option value="T:${escapeHtml(t.id)}">${escapeHtml(t.kode + ' · ' + t.judul)}</option>`).join('') + '<option value="tugasBaru">Tugas baru…</option>' : '<option value="tugas">Tugas</option><option value="tugasBaru">Tugas baru (kolom tugas)…</option>'}</select></div>
        <div class="col-md-6"><label class="form-label" for="inMaks">Nilai maksimal di berkas</label><input class="form-control" id="inMaks" inputmode="numeric" value="100">
          <div class="form-text">Misal skor CBT dari 40 → isi 40, otomatis diubah ke skala 100.</div></div>
        <div class="col-12" id="inTugasBaru" hidden><div class="row g-3"><div class="col-md-6"><label class="form-label" for="inJudul">Judul tugas</label><input class="form-control" id="inJudul" maxlength="60" placeholder="Contoh: Kuis CBT Bab 3"></div>
          <div class="col-md-6"><label class="form-label" for="inCatatan">Catatan tugas</label><input class="form-control" id="inCatatan" maxlength="300" placeholder="Contoh: Kuis online 20 soal"></div></div></div>
      </div>
      <label class="dropzone mt-3" id="inDrop"><i class="bi bi-file-earmark-spreadsheet" aria-hidden="true"></i>
        <span>Seret &amp; lepas berkas di sini, atau <span class="text-link">pilih berkas</span></span><small>.xlsx, .xls, atau .csv · kolom Nama/NISN dan Nilai/Skor</small>
        <input type="file" id="inFile" accept=".xlsx,.xls,.csv"></label>
      <div id="inHasil" class="mt-3" aria-live="polite"></div>`,
    onSubmit: async (form, btn, m) => {
      if (!token) return showToast('Pilih berkas dulu', 'Nilai diperiksa sebelum disimpan.', 'warning');
      setBusy(btn, true);
      try { const r = await callApi('simpanImporNilai', { token }, { batasMs: 120000, sesudah: [['getNilai', nilKey()]] }); m.hide(); showToast(`${r.jumlah} nilai diimpor`, 'Tercatat di riwayat perubahan sebagai "Impor Excel".', 'success'); loadNilai(); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    } });
  const save = el('formModalSave'); save.disabled = true;
  let berkas = null;
  const ubahTujuan = () => { el('inTugasBaru').hidden = el('inTujuan').value !== 'tugasBaru'; if (berkas) periksa(); };
  const periksa = () => {
    if (!berkas) return;
    if (el('inTujuan').value === 'tugasBaru' && !el('inJudul').value.trim()) { setFieldError(el('inJudul'), 'Isi judul tugas.'); return; }
    showLoading('inHasil', 'table', 3); save.disabled = true; token = null;
    const reader = new FileReader();
    reader.onload = () => callApi('previewImporNilai', { ...nilKey(), tujuan: el('inTujuan').value, nilaiMaks: el('inMaks').value, judulTugas: el('inJudul').value.trim(), catatanTugas: el('inCatatan').value.trim(),
      namaBerkas: berkas.name, mimeType: berkas.type || 'application/octet-stream', base64: String(reader.result).split(',')[1] })
      .then(r => {
        token = r.token; const box = el('inHasil'); box.removeAttribute('aria-busy');
        box.innerHTML = `<p class="small mb-2"><b>${escapeHtml(berkas.name)}</b> · kolom nilai: <b>${escapeHtml(r.kolomNilai)}</b> · <span class="ok">${r.jumlahValid} siap</span>${r.jumlahGagal ? ` · <span class="bad">${r.jumlahGagal} tidak ikut</span>` : ''}</p>
          ${r.tanpaNilai.length ? `<p class="small text-muted mb-2">Tidak ada di berkas (nilainya tidak diubah): ${r.tanpaNilai.slice(0, 8).map(escapeHtml).join(', ')}${r.tanpaNilai.length > 8 ? ' dan ' + (r.tanpaNilai.length - 8) + ' lainnya' : ''}</p>` : ''}
          <div class="table-card import-preview"><div class="table-responsive"><table class="table mb-0">
          <thead><tr><th class="th-upper">Baris</th><th class="th-upper">Di berkas</th><th class="th-upper">Siswa</th><th class="th-upper">Nilai</th><th class="th-upper">Status</th></tr></thead>
          <tbody>${r.rows.map(x => `<tr class="${x.valid ? '' : 'row-bad'}"><td data-label="Baris">${x.baris}</td><td data-label="Di berkas" class="cell-title"><span class="cell-main fw-normal">${escapeHtml(x.namaBerkas)}</span></td>
            <td data-label="Siswa">${escapeHtml(x.siswa || '–')}</td><td data-label="Nilai">${x.nilai == null ? '–' : formatDesimal(x.nilai)}</td>
            <td data-label="Status" class="${x.valid ? 'ok' : 'bad'}"><i class="bi ${x.valid ? 'bi-check-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i> ${escapeHtml(x.pesan)}</td></tr>`).join('')}</tbody></table></div></div>`;
        save.disabled = !r.jumlahValid; save.textContent = r.jumlahValid ? `Simpan ${r.jumlahValid} nilai` : 'Simpan nilai';
      }).catch(err => handleLoadError('inHasil', err, periksa));
    reader.readAsDataURL(berkas);
  };
  el('inTujuan').onchange = ubahTujuan; el('inMaks').onchange = periksa; el('inJudul').onchange = periksa;
  el('inFile').onchange = () => { berkas = el('inFile').files[0]; periksa(); };
  const drop = el('inDrop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('is-over'); berkas = e.dataTransfer.files[0]; periksa(); };
}

/* ---------- v1.3.1 Data contoh ---------- */
async function buatContohUI(btn) {
  const km = await ensurePilihan().catch(() => ({ kelas: [], mapel: [] }));
  const lanjut = async (idMapel, tombol, m) => {
    setBusy(tombol, true);
    try {
      const r = await callApi('buatDataContoh', { idMapel }, { batasMs: 120000 });
      if (m) m.hide();
      showToast('Data contoh siap', `${r.namaKelas} · ${r.jumlahSiswa} siswa · ${r.pertemuan} pertemuan`, 'success');
      state.pick.idKelas = r.idKelas; state.pick.idMapel = r.idMapel; state.pickManual = isoToday() + '|23:59';
      await ensurePilihan();
      if (state.current === 'pengaturan') loadPemeliharaan(); else navigateTo('rekap', { force: true });
    } catch (e) { handleWriteError(e); } finally { setBusy(tombol, false); }
  };
  if (km.mapel.length <= 1) return lanjut(km.mapel[0] ? km.mapel[0].id : '', btn);
  openFormModal({
    title: 'Buat data contoh', saveLabel: 'Buat data contoh',
    bodyHtml: `<p class="text-muted small">Dibuat 1 kelas "Kelas Contoh" berisi 30 siswa beserta absensi, keaktifan, nilai, remedial, dan jurnal. Semuanya bisa dihapus sekaligus nanti.</p>
      <label class="form-label" for="dcMapel">Mata pelajaran</label>
      <select class="form-select" id="dcMapel">${km.mapel.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.nama)}</option>`).join('')}</select>`,
    onSubmit: (form, b, m) => lanjut(el('dcMapel').value, b, m)
  });
}
async function hapusContohUI(btn) {
  if (!await confirmDialog({ title: 'Hapus semua data contoh?', message: 'Kelas contoh beserta siswa, absensi, keaktifan, nilai, remedial, dan jurnalnya dihapus. Kelas dan data asli tidak tersentuh.', confirmLabel: 'Hapus data contoh' })) return;
  setBusy(btn, true);
  try {
    const r = await callApi('hapusDataContoh', {}, { batasMs: 120000 });
    showToast('Data contoh dihapus', r.namaKelas || '', 'success');
    state.pick.idKelas = ''; state.pick.idMapel = ''; state.pickManual = '';
    await ensurePilihan(); loadPemeliharaan();
  } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
}

/* ---------- Aksi baru ---------- */
Object.assign(ACTIONS, {
  'outbox': () => Outbox.kirim(true),
  'goto-jadwal': () => { state.setTab = 'jadwal'; navigateTo('pengaturan'); },
  'buka-slot': b => { state.pick.idKelas = b.dataset.kelas; state.pick.idMapel = b.dataset.mapel; state.pickManual = ''; navigateTo('absensi'); },
  'pakai-jadwal': b => { state.pickManual = ''; ({ abs: loadAbsensi, akt: loadKeaktifan, nil: () => loadNilai() })[b.dataset.prefix](); },
  'templat-jadwal': () => unduhTeks(TEMPLAT_JADWAL, 'templat-jadwal-mengajar.csv'),
  'unggah-jadwal': () => openUnggahJadwal(),
  'add-jadwal': () => openJadwalForm(),
  'edit-jadwal': b => openJadwalForm(findBy(state.jadwal.baris, b.dataset.id)),
  'delete-jadwal': async b => {
    const j = findBy(state.jadwal.baris, b.dataset.id);
    if (!await confirmDialog({ title: `Hapus jadwal ${j.namaKelas} ${NAMA_HARI_JADWAL[j.hari]} ${jamTampil(j.jamMulai)}?`, message: 'Data absensi dan nilai tidak ikut terhapus.', confirmLabel: 'Hapus jadwal' })) return;
    try { await callApi('deleteJadwalBaris', { id: j.id }, { sesudah: [['getJadwal', {}]] }); showToast('Jadwal dihapus', '', 'success'); loadJadwalSet(); } catch (e) { handleWriteError(e); }
  },
  'jurnal-siswa': b => { const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); on ? state.jurnalPilih.add(b.dataset.id) : state.jurnalPilih.delete(b.dataset.id); },
  'jurnal-simpan': b => simpanJurnal(b),
  'jurnal-hapus': async () => {
    if (!await confirmDialog({ title: 'Hapus jurnal pertemuan ini?', message: formatTglPanjang(absKey().tanggal), confirmLabel: 'Hapus jurnal' })) return;
    try { await callApi('deleteJurnal', absKey(), { sesudah: [['getJurnal', absKey()]] }); showToast('Jurnal dihapus', '', 'success'); loadJurnal(); } catch (e) { handleWriteError(e); }
  },
  'panggil-acak': () => openPemanggilAcak(),
  'rem-filter': b => { state.remFilter = b.dataset.f; renderRemedial(state.remedial); },
  'rem-catat': b => openRemedialForm(findBy(state.remedial.siswa, b.dataset.id), b.dataset.jenis),
  'rapor': b => openRapor(b.dataset.id, state.pick.idMapel),
  'rapor-cetak': cetakRapor,
  'catatan-siswa': b => openCatatanSiswa(b.dataset.id),
  'status-siswa': b => openStatusSiswa(b.dataset.id),
  'cadangkan': async b => { setBusy(b, true); try { const r = await callApi('buatCadangan', {}, { batasMs: 120000 }); showToast('Cadangan dibuat', r.nama, 'success'); loadPemeliharaan(); } catch (e) { handleWriteError(e); } finally { setBusy(b, false); } },
  'pulihkan': b => pulihkanUI(b.dataset.id),
  'tutup-semester': () => tutupSemesterUI(),
  'segarkan-data': async b => { setBusy(b, true); try { await callApi('segarkanData'); Data.hapusSemua(); showToast('Data disegarkan', 'Perubahan di Google Sheets sudah terbaca.', 'success'); } catch (e) { handleWriteError(e); } finally { setBusy(b, false); } },
  'uji-layanan': b => jalankanUjiLayanan(b),
  'buat-contoh': b => buatContohUI(b),
  'add-tugas': () => openTugasForm(),
  'lihat-tugas': b => lihatTugas(b.dataset.id),
  'ubah-tugas': b => { bootstrap.Modal.getInstance(el('formModal'))?.hide(); setTimeout(() => openTugasForm(state.nilai.tugasList.find(x => x.id === b.dataset.id)), 320); },
  'hapus-tugas': async b => {
    const t = state.nilai.tugasList.find(x => x.id === b.dataset.id); bootstrap.Modal.getInstance(el('formModal'))?.hide();
    if (!await confirmDialog({ title: `Hapus kolom ${t.kode} · ${t.judul}?`, message: 'Nilai semua siswa untuk tugas ini ikut terhapus dan rata-rata tugas dihitung ulang.', confirmLabel: 'Hapus kolom' })) return;
    try { await callApi('deleteTugas', { id: t.id }, { sesudah: [['getNilai', nilKey()]] }); showToast('Kolom tugas dihapus', t.judul, 'success'); loadNilai(); } catch (e) { handleWriteError(e); }
  },
  'tugas-belum': b => tugasBelumModal(b.dataset.id),
  'penyesuaian': () => openPenyesuaian(),
  'mode-katrol': () => openModeKatrol(),
  'abk-siswa': b => openAbkSiswa(b.dataset.id),
  'kunci-nilai': () => kunciNilaiUI(),
  'riwayat-nilai': () => riwayatNilaiUI(),
  'impor-nilai': () => imporNilaiUI(),
  'hapus-contoh': b => hapusContohUI(b),
  'buka-contoh': b => { state.pick.idKelas = b.dataset.kelas; state.pick.idMapel = b.dataset.mapel; state.pickManual = isoToday() + '|23:59'; navigateTo('rekap'); }
});
// Dashboard: tombol "Lihat" siswa perlu perhatian membuka rapor bila id tersedia
{
  const lihatLama = ACTIONS['lihat-siswa'];
  ACTIONS['lihat-siswa'] = b => { const ph = ((state.dashData || {}).perhatian || []).find(p => p.nama === b.dataset.nama); if (ph && ph.idSiswa) openRapor(ph.idSiswa); else lihatLama(b); };
}


/* ---------- v1.5.1 Tooltip tombol ikon (laptop: arahkan kursor / fokus keyboard) ---------- */
(() => {
  if (!window.matchMedia || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let tip = null, t = null, sasaran = null;
  const teks = b => b.dataset.tip || (b.getAttribute('aria-label') || '').split(' · ')[0];
  const sembunyi = () => { clearTimeout(t); sasaran = null; if (tip) tip.classList.remove('show'); };
  const tampil = b => {
    const isi = teks(b); if (!isi || document.documentElement.classList.contains('sidebar-hover')) return;
    if (!tip) { tip = document.createElement('div'); tip.className = 'tip-float'; tip.setAttribute('role', 'tooltip'); tip.id = 'tipFloat'; document.body.appendChild(tip); }
    tip.textContent = isi; tip.classList.add('show');
    const r = b.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.top - h - 8;
    x = Math.max(8, Math.min(x, innerWidth - w - 8)); if (y < 8) y = r.bottom + 8;
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  };
  const cocok = e => e.target.closest && e.target.closest('.btn-icon, .note-btn, [data-tip]:not(.sidebar *)');
  document.addEventListener('mouseover', e => { const b = cocok(e); if (!b || b === sasaran) return; sembunyi(); sasaran = b; t = setTimeout(() => tampil(b), 250); });
  document.addEventListener('mouseout', e => { const b = cocok(e); if (b && !b.contains(e.relatedTarget)) sembunyi(); });
  document.addEventListener('focusin', e => { const b = cocok(e); if (b && b.matches(':focus-visible')) { sasaran = b; tampil(b); } });
  document.addEventListener('focusout', sembunyi);
  ['scroll', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, sembunyi, true));
})();


/* ═══════════════════════════════════════════════════════════════════════
   v1.6.0 — status nilai di halaman Nilai, CP → TP (AI Gemini) & deskripsi rapor,
   siswa perlu perhatian, perbandingan antar kelas, penyedia AI (tampilan proyektor dihapus di v1.6.2)
   ═══════════════════════════════════════════════════════════════════════ */
const potongTeks = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
function salinTeks(teks, label) {
  const ok = () => showToast((label || 'Teks') + ' tersalin', 'Tempel (Ctrl+V) di tempat tujuan.', 'success');
  const cadangan = () => {
    const ta = document.createElement('textarea'); ta.value = teks; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let hasil = false; try { hasil = document.execCommand('copy'); } catch (e) { }
    ta.remove(); hasil ? ok() : showToast('Tidak bisa menyalin otomatis', 'Pilih teksnya lalu tekan Ctrl+C.', 'warning');
  };
  try { if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(teks).then(ok, cadangan); else cadangan(); } catch (e) { cadangan(); }
}

/* ---------- A. Status nilai langsung di halaman Nilai ---------- */
state.nilFilter = 'semua'; state.nilUrut = 'absen';
function kolomHasilNilai() {
  const ct = kelasContoh();
  return `<th class="text-center th-hasil">${ct ? 'Nilai' : 'Skor asli'}</th>${ct ? '' : '<th class="text-center th-hasil">Nilai akhir</th>'}<th class="th-status">Status</th>`;
}
function selHasilNilai(s) {
  const ct = kelasContoh(), id = escapeHtml(s.id);
  return `<td class="text-center td-hasil" data-label="${ct ? 'Nilai' : 'Skor asli'}"><span class="nh-asli" data-hasil-asli="${id}">–</span></td>`
    + (ct ? '' : `<td class="text-center td-hasil" data-label="Nilai akhir"><span class="nh-akhir" data-hasil-akhir="${id}">–</span></td>`)
    + `<td class="td-status" data-label="Status"><div class="nh-status" data-hasil-status="${id}"></div></td>`;
}
/** v1.7: skor asli & nilai akhir dihitung langsung di HP/laptop dengan rumus yang sama dengan server (RumusNilai). */
function hitungLangsung(sw) {
  const N = state.nilai, R = N.rumus, h = sw.hasil || {};
  const angka = v => v == null || v === '' ? null : (Number.isFinite(Number(String(v).replace(',', '.'))) ? Number(String(v).replace(',', '.')) : NaN);
  const TL = N.tugasList || [], din = tugasDinilai();
  const tg = TL.length ? rataTugasTepat(sw, din) : angka(sw.tugas), ut = angka(sw.uts), ua = angka(sw.uas);
  const kosong = [TL.length ? (!din.length ? 'tugas' : tg == null ? 'tugas (susulan)' : null) : (tg == null ? 'tugas' : null), ut == null ? 'UTS' : null, ua == null ? 'UAS' : null].filter(Boolean);
  if ([tg, ut, ua].some(v => Number.isNaN(v) || (v != null && (v < 0 || v > 100)))) return { raw: null, kosong };
  if (!R) return { raw: h.skorMentah ?? h.asli ?? null, skor: h.asli ?? null, akhir: h.akhir ?? null, kosong };
  const kA = h.kAktif !== undefined ? h.kAktif : h.skorAktif, kH = h.kHadir !== undefined ? h.kHadir : h.skorAbsen;
  let raw = RumusNilai.skor({ tugas: tg, uts: ut, uas: ua, keaktifan: kA, kehadiran: kH }, R);
  const adj = (N.penyesuaian && (N.penyesuaian.efektif ?? N.penyesuaian.poin)) || 0;
  if (raw != null && adj) raw = Math.max(0, Math.min(100, raw + adj));
  if (raw == null) return { raw: null, kosong };
  const skor = Math.round(raw * 10) / 10, kkm = h.kkm ?? (N.kkmKhusus || {})[sw.id] ?? N.kkm ?? 70;
  let akhir = Math.round(RumusNilai.petakan(raw, R) * 10) / 10, nilaiKkm = false;
  const st = TL.length ? { wajib: din.filter(t => !susulanTugas(sw.tugasNilai[t.id])).length, kumpul: din.filter(t => angkaTugas(sw.tugasNilai[t.id])).length } : null;
  const tanpaTugas = st ? st.wajib > 0 && st.kumpul === 0 : tg === 0;
  if (R.nilaiKkm && skor < kkm && tanpaTugas && (h.maju || 0) === 0 && N.pertemuan > 0) { akhir = kkm; nilaiKkm = true; }
  return { raw, skor, akhir, nilaiKkm, kkm, kosong };
}
/** Tetap ada untuk kode lama: skor asli langsung (1 desimal). */
function asliLangsung(sw) { return hitungLangsung(sw).skor ?? null; }
function statusNilai(sw) {
  const h = sw.hasil || {}, L = hitungLangsung(sw), a = L.skor ?? null, ct = kelasContoh();
  const kkm = L.kkm ?? h.kkm ?? (state.nilai.kkmKhusus || {})[sw.id] ?? state.nilai.kkm ?? 70;
  const sama = a == null ? h.asli == null : h.asli != null && Math.abs(a - h.asli) < 0.05 && (ct || h.akhir == null || Math.abs((L.akhir ?? 0) - h.akhir) < 0.05);
  const dasar = { a, kkm, sama, raw: L.raw, akhir: L.akhir ?? null, nilaiKkm: !!L.nilaiKkm, kosong: L.kosong || [] };
  if (a == null) return { k: 'belum', ...dasar };
  const remidi = state.nilai.naikKkm !== false && h.remedial != null && h.remedial >= kkm;
  if (a >= kkm) return { k: 'tuntas', ...dasar };
  return { k: remidi ? 'remidi' : 'kurang', ...dasar };
}
function pilStatusNilai(st, sw) {
  const ct = kelasContoh(), sementara = st.sama ? '' : ' is-sementara', judul = st.sama ? '' : ' title="Perkiraan dari nilai yang baru diketik. Simpan untuk memastikan."';
  if (st.k === 'belum') return '<span class="badge-st neutral"><i class="bi bi-hourglass" aria-hidden="true"></i>Belum ada nilai</span>';
  if (st.k === 'tuntas') return `<span class="grade-pill tuntas${sementara}"${judul}><i class="bi bi-check-lg" aria-hidden="true"></i> Tuntas</span>`;
  if (st.k === 'remidi') return '<span class="grade-pill tuntas-remidi"><i class="bi bi-arrow-repeat" aria-hidden="true"></i> Tuntas setelah remidi</span>';
  const tombol = st.sama && !state.nilai.terkunci ? `<button type="button" class="btn btn-sm btn-remidi" data-action="nil-remidi" data-id="${escapeHtml(sw.id)}" aria-label="Catat remidi ${escapeHtml(sw.nama)}"><i class="bi bi-arrow-repeat" aria-hidden="true"></i> Remidi</button>` : '';
  return `<span class="grade-pill katrol${sementara}"${judul}><i class="bi bi-exclamation-lg" aria-hidden="true"></i> ${ct ? 'Remidi' : 'Belum tuntas – perlu remedial'}</span>${tombol}`;
}
const KELOMPOK_NILAI = { tuntas: ['tuntas', 'remidi'], kurang: ['kurang'], belum: ['belum'] };
function segarkanHasilNilai(opts = {}) {
  const N = state.nilai; if (!N.siswa || !N.siswa.length || !el('nilRingkas')) return;
  const ct = kelasContoh(), status = {};
  N.siswa.forEach(sw => {
    const st = status[sw.id] = statusNilai(sw), id = CSS.escape(sw.id);
    const eA = document.querySelector(`[data-hasil-asli="${id}"]`), eK = document.querySelector(`[data-hasil-akhir="${id}"]`), eS = document.querySelector(`[data-hasil-status="${id}"]`);
    if (eA) {
      eA.innerHTML = st.a == null ? '–' : formatDesimal(st.a) + (st.kosong.length && !ct ? `<small class="nh-ket" title="Komponen yang belum ada dilewati, bobotnya dibagi ke komponen lain">tanpa ${escapeHtml(st.kosong.join(', '))}</small>` : '');
      eA.classList.toggle('is-kurang', st.a != null && st.a < st.kkm);
    }
    if (eK) eK.innerHTML = st.akhir == null ? '–' : `<span class="${st.sama ? '' : 'nh-kira'}"${st.sama ? '' : ' title="Perkiraan. Simpan untuk menghitung resmi."'}>${formatDesimal(st.akhir)}</span>`
      + (st.nilaiKkm ? '<small class="nh-ket nh-kkm" title="Tidak mengumpulkan tugas sama sekali, tidak pernah maju, dan skor di bawah KKM">nilai KKM</small>' : '');
    if (eS) eS.innerHTML = pilStatusNilai(st, sw);
  });
  document.querySelectorAll('#tableNilai .score-input').forEach(i => { i.classList.toggle('is-kosong', i.value.trim() === '' && !i.disabled); i.classList.toggle('is-susulan', /^s$/i.test(i.value.trim())); });
  // ringkasan + saring
  const hit = g => N.siswa.filter(sw => KELOMPOK_NILAI[g].includes(status[sw.id].k)).length;
  const belumLengkap = N.siswa.filter(sw => status[sw.id].k === 'belum' || status[sw.id].kosong.length).length;
  const punyaTugas = (N.tugasList || []).length > 0, belumTugas = punyaTugas ? N.siswa.filter(sw => tugasBelumSiswa(sw).length).length : 0;
  const nilaiAda = N.siswa.map(sw => status[sw.id].a).filter(v => v != null), rata = nilaiAda.length ? nilaiAda.reduce((x, y) => x + y, 0) / nilaiAda.length : null;
  const chip = (f, label, n, tone) => `<button type="button" class="chip nil-chip${tone ? ' t-' + tone : ''}" data-action="nil-filter" data-f="${f}" aria-pressed="${state.nilFilter === f}">${label}<b>${n}</b></button>`;
  el('nilRingkas').innerHTML = `<div class="chip-group" role="group" aria-label="Saring siswa menurut status nilai">
      ${chip('semua', 'Semua', N.siswa.length)}${chip('kurang', ct ? 'Remidi' : 'Belum tuntas', hit('kurang'), 'a')}${chip('belum', 'Belum lengkap', belumLengkap, 'n')}
      ${punyaTugas ? chip('tugas', 'Tugas belum', belumTugas, 's') : ''}${chip('tuntas', 'Tuntas', hit('tuntas'), 'h')}</div>
    <div class="nil-ring-kanan"><span class="nil-rata">${rata == null ? 'Rata-rata belum ada' : `Rata-rata ${ct ? 'nilai' : 'skor asli'} <b>${formatDesimal(rata)}</b>`} · KKM ${N.kkm ?? 70}</span>
      <label class="nil-urut"><select class="form-select form-select-sm" id="nilUrut" aria-label="Urutkan siswa">
        ${[['absen', 'Urut absen'], ['rendah', 'Skor terendah dulu'], ['tinggi', 'Skor tertinggi dulu']].map(([v, l]) => `<option value="${v}" ${state.nilUrut === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>`;
  tampilUrutanNilai(status);
  if (opts.susun !== false) susunBarisNilai(status);
  else state.nilai._status = status;
}
function susunBarisNilai(status) {
  const N = state.nilai, tb = document.querySelector('#tableNilai tbody'); if (!tb) return;
  status = status || Object.fromEntries(N.siswa.map(sw => [sw.id, statusNilai(sw)]));
  const urut = N.siswa.map((sw, i) => ({ sw, i, a: status[sw.id].a }));
  if (state.nilUrut !== 'absen') urut.sort((x, y) => (x.a == null) - (y.a == null) || (state.nilUrut === 'rendah' ? x.a - y.a : y.a - x.a) || x.i - y.i);
  const f = state.nilFilter, cocok = sw => f === 'semua' || (f === 'tugas' ? tugasBelumSiswa(sw).length > 0 : f === 'belum' ? (status[sw.id].k === 'belum' || status[sw.id].kosong.length > 0) : KELOMPOK_NILAI[f].includes(status[sw.id].k));
  let tampil = 0;
  urut.forEach(({ sw }) => { const tr = tb.querySelector(`tr[data-id="${CSS.escape(sw.id)}"]`); if (!tr) return; tb.appendChild(tr); tr.hidden = !cocok(sw); if (!tr.hidden) tampil++; });
  let kosong = el('nilKosongFilter');
  if (!tampil) {
    if (!kosong) { kosong = document.createElement('p'); kosong.id = 'nilKosongFilter'; kosong.className = 'nil-kosong'; tb.closest('.table-card').after(kosong); }
    kosong.innerHTML = `<i class="bi bi-emoji-smile" aria-hidden="true"></i> Tidak ada siswa di daftar ini. <a href="#" data-action="nil-filter" data-f="semua">Tampilkan semua</a>`;
  } else if (kosong) kosong.remove();
}
/** Sesudah simpan: ambil nilai akhir, katrol, dan status resmi dari server tanpa menggambar ulang tabel. */
function segarkanHasilSetelahSimpan() {
  const key = nilKey();
  callApi('getNilai', key, { diam: true }).then(d => {                 // biasanya sudah terisi oleh _sesudah saveNilai (0 panggilan)
    if (state.nilai.dirty || state.current !== 'nilai' || key.idKelas !== state.pick.idKelas || !d || !d.siswa) return;
    const h = Object.fromEntries(d.siswa.map(x => [x.id, x.hasil]));
    state.nilai.siswa.forEach(sw => { if (h[sw.id] !== undefined) sw.hasil = h[sw.id]; });
    if (d.penyesuaian) state.nilai.penyesuaian = d.penyesuaian;
    state.nilai.original = JSON.stringify(state.nilai.siswa);
    segarkanHasilNilai({ susun: false });
  }).catch(() => { });
}
const segarkanHasilNilaiTunda = debounce(() => segarkanHasilNilai({ susun: false }), 120);
document.addEventListener('input', e => { const t = e.target; if (t.dataset && (t.dataset.nilai || t.dataset.tugas)) { t.classList.toggle('is-kosong', t.value.trim() === ''); segarkanHasilNilaiTunda(); } });
document.addEventListener('change', e => { if (e.target.id === 'nilUrut') { state.nilUrut = e.target.value; susunBarisNilai(); } });

/** Pilihan TP di formulir kolom tugas. */
function pilihTPTugas(t) {
  const L = state.nilai.tpList || [], cur = t ? t.idTP || '' : '';
  if (!L.length) return `<div class="col-12"><p class="info-note mb-0"><i class="bi bi-bullseye" aria-hidden="true"></i><span>Belum ada TP untuk mapel ini. Isi CP lalu turunkan TP di menu <a href="#/capaian" data-section="capaian" data-bs-dismiss="modal">CP &amp; TP</a>, agar nilai tugas bisa dipakai untuk deskripsi rapor.</span></p></div>`;
  const grup = {}; L.forEach(x => { const g = x.tingkat ? 'Kelas ' + x.tingkat : 'Tanpa tingkat'; (grup[g] = grup[g] || []).push(x); });
  return `<div class="col-12"><label class="form-label" for="tgTP">Tujuan pembelajaran (TP) <span class="text-muted">(untuk deskripsi rapor)</span></label>
    <select class="form-select" id="tgTP"><option value="">Tanpa TP</option>${Object.keys(grup).map(g => `<optgroup label="${escapeHtml(g)}">${grup[g].map(x =>
      `<option value="${escapeHtml(x.id)}" ${x.id === cur ? 'selected' : ''}>TP ${escapeHtml(x.kode)} · ${escapeHtml(potongTeks(x.frasa || x.deskripsi, 70))}</option>`).join('')}</optgroup>`).join('')}</select>
    <div class="form-text">Nilai tugas ini ikut menghitung nilai TP tersebut di deskripsi rapor.</div></div>`;
}

/* ---------- B2. Siswa perlu perhatian (Dashboard) ---------- */
const IKON_PH = { alpa: ['a', 'bi-x-circle'], hadir: ['s', 'bi-clipboard-x'], kkm: ['a', 'bi-exclamation-circle'], tugas: ['s', 'bi-journal-x'], turun: ['i', 'bi-graph-down-arrow'], pasif: ['a', 'bi-person-x'] };
function barisPerhatian(p) {
  const al = p.alasanList || [{ jenis: p.jenis, teks: p.alasan }];
  return `<li><span class="initials ${al[0].jenis === 'alpa' || al[0].jenis === 'kkm' ? 't-a' : 't-s'}" aria-hidden="true">${escapeHtml(inisial(p.nama))}</span>
    <div class="lr-main"><b>${escapeHtml(p.nama)}</b><small>${escapeHtml(p.kelas)}</small>
      <span class="ph-alasan">${al.slice(0, 3).map(a => { const ic = IKON_PH[a.jenis] || ['s', 'bi-exclamation-circle']; return `<span class="badge-st ${ic[0]}"><i class="bi ${ic[1]}" aria-hidden="true"></i>${escapeHtml(a.teks)}</span>`; }).join('')}</span></div>
    <button type="button" class="btn btn-secondary btn-sm" data-action="lihat-siswa" data-nama="${escapeHtml(p.nama)}" aria-label="Lihat rapor ${escapeHtml(p.nama)}">Lihat</button></li>`;
}

/* ---------- B3. Perbandingan antar kelas (Rekap) ---------- */
{
  const renderRekapLama = renderRekap;
  renderRekap = function (data) { renderRekapLama(data); muatBanding(); };
}
function muatBanding() {
  const box = el('rekapBanding'); if (!box) return;
  if (!state.rekap.data || kelasContoh()) { box.innerHTML = ''; return; }
  callApi('getBandingKelas', { idMapel: state.pick.idMapel }).then(renderBanding).catch(() => { box.innerHTML = ''; });
}
function renderBanding(d) {
  const box = el('rekapBanding'); if (!box || state.current !== 'rekap') return;
  const cur = state.pick.idKelas, K = d.kelas.filter(k => !k.contoh || k.id === cur), nmMapel = (d.mapel.find(m => m.id === d.idMapel) || {}).nama || '';
  if (K.length < 2) { box.innerHTML = `<div class="banding-hint"><i class="bi bi-bar-chart-steps" aria-hidden="true"></i><span>Perbandingan antar kelas muncul bila ${escapeHtml(nmMapel)} diajarkan di 2 kelas atau lebih.</span></div>`; return; }
  const v = x => x == null ? '–' : formatDesimal(x), pct = x => x == null ? '–' : formatDesimal(x) + '%', R = d.rataSemua;
  box.innerHTML = `<div class="tile banding-tile"><div class="panel-head"><div><h2 class="section-title">Perbandingan antar kelas</h2>
      <p class="panel-sub">${escapeHtml(nmMapel)} · semester ini · kelas yang sedang dibuka ditebalkan</p></div></div>
    <div class="chart-box banding-chart"><canvas id="rekBanding" role="img" aria-label="Perbandingan rata-rata nilai akhir, persen tuntas, dan persen hadir ${K.length} kelas"></canvas></div>
    <div class="table-responsive"><table class="table tbl-banding"><thead><tr><th>Kelas</th><th class="num">Siswa</th><th class="num">Rata nilai akhir</th><th class="num">Tuntas</th><th class="num">Hadir</th><th class="num">Keaktifan</th></tr></thead>
      <tbody>${K.map(k => `<tr class="${k.id === cur ? 'is-cur' : ''}"><td data-label="Kelas"><b>${escapeHtml(k.nama)}</b>${k.contoh ? ' <span class="badge-st neutral">Contoh</span>' : ''}${k.id === cur ? ' <span class="badge-st i">dibuka</span>' : ''}</td>
        <td class="num" data-label="Siswa">${k.jumlahSiswa}${k.dinilai < k.jumlahSiswa ? `<small class="text-muted"> (${k.dinilai} dinilai)</small>` : ''}</td>
        <td class="num" data-label="Rata nilai akhir">${v(k.rataAkhir)}</td><td class="num" data-label="Tuntas">${pct(k.persenTuntas)}</td>
        <td class="num" data-label="Hadir">${pct(k.persenHadir)}</td><td class="num" data-label="Keaktifan">${v(k.rataKeaktifan)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td data-label="Kelas">Semua kelas (rata-rata)</td><td class="num" data-label="Siswa">${K.reduce((j, k) => j + k.jumlahSiswa, 0)}</td><td class="num" data-label="Rata nilai akhir">${v(R.rataAkhir)}</td>
        <td class="num" data-label="Tuntas">${pct(R.persenTuntas)}</td><td class="num" data-label="Hadir">${pct(R.persenHadir)}</td><td class="num" data-label="Keaktifan">${v(R.rataKeaktifan)}</td></tr></tfoot></table></div></div>`;
  renderChart('rekBanding', () => ({
    type: 'bar',
    data: { labels: K.map(k => k.nama), datasets: [
      { label: 'Rata nilai akhir', data: K.map(k => k.rataAkhir), backgroundColor: getCssVar('--chart-1'), borderRadius: 4, maxBarThickness: 26 },
      { label: '% tuntas', data: K.map(k => k.persenTuntas), backgroundColor: getCssVar('--st-h'), borderRadius: 4, maxBarThickness: 26 },
      { label: '% hadir', data: K.map(k => k.persenHadir), backgroundColor: getCssVar('--chart-3'), borderRadius: 4, maxBarThickness: 26 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12, useBorderRadius: true, borderRadius: 3 } } },
      scales: { y: { min: 0, max: 100, ticks: { stepSize: 25 }, grid: { color: getCssVar('--border-color') } },
        x: { grid: { display: false }, ticks: { font: c => ({ weight: K[c.index] && K[c.index].id === cur ? 800 : 600 }) } } } }
  }));
}

/* ---------- B1. CP & TP ---------- */
PAGE_TITLES.capaian = 'CP & TP';
SECTION_LOADERS.capaian = loadCapaian;
state.cp = { idMapel: '', tab: 'tp', idKelas: '', data: null, dk: null };
const ELEMEN_MTK = ['Bilangan', 'Aljabar', 'Pengukuran', 'Geometri', 'Analisis Data dan Peluang'];
const cpKunci = () => ({ idMapel: state.cp.idMapel || state.pick.idMapel || '' });
function loadCapaian() {
  setTab('cp', state.cp.tab);
  const box = el('cpBody');
  if (!box.dataset.loaded) showLoading('cpBody', 'list', 5);
  return callApi('getCapaian', cpKunci()).then(renderCapaian).catch(err => handleLoadError('cpBody', err, loadCapaian));
}
function renderCapaian(d) {
  state.cp.data = d; state.cp.idMapel = d.idMapel;
  const box = el('cpBody'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  el('cpMapel').innerHTML = d.mapel.map(m => `<option value="${escapeHtml(m.id)}" ${m.id === d.idMapel ? 'selected' : ''}>${escapeHtml(m.nama)}</option>`).join('');
  el('cpMapel').disabled = !d.mapel.length;
  const kls = d.kelas.filter(k => k.idMapel === d.idMapel).concat(d.kelas.filter(k => k.idMapel !== d.idMapel));
  if (!state.cp.idKelas || !kls.some(k => k.id === state.cp.idKelas)) state.cp.idKelas = (kls.find(k => k.id === state.pick.idKelas && k.idMapel === d.idMapel) || kls[0] || {}).id || '';
  el('cpKelas').innerHTML = kls.map(k => `<option value="${escapeHtml(k.id)}" ${k.id === state.cp.idKelas ? 'selected' : ''}>${escapeHtml(k.nama)}</option>`).join('');
  el('cpKelas').disabled = !kls.length;
  el('cpAiChip').innerHTML = d.ai.siap
    ? `<span class="ai-chip ok" title="${escapeHtml(d.ai.penyedia.join(', '))}"><i class="bi bi-stars" aria-hidden="true"></i> AI siap · ${escapeHtml(potongTeks(d.ai.penyedia[0], 38))}</span>`
    : '<button type="button" class="ai-chip warn" data-action="goto-ai"><i class="bi bi-key" aria-hidden="true"></i> AI belum diatur</button>';
  if (!d.mapel.length) return showState('cpBody', 'empty', { icon: 'bi-journal', title: 'Belum ada mata pelajaran', text: 'Tambahkan mata pelajaran di menu Kelas & Mapel dulu.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  const grup = {}; d.tp.forEach(t => { const g = t.tingkat ? 'Kelas ' + t.tingkat : 'Tanpa tingkat'; (grup[g] = grup[g] || []).push(t); });
  const SEM = { 1: 'Ganjil', 2: 'Genap' };
  box.innerHTML = `${d.ai.siap ? '' : `<div class="info-note warn-note mb-3"><i class="bi bi-key" aria-hidden="true"></i><span><b>Kunci API Gemini belum diisi.</b> Ambil kunci gratis di aistudio.google.com, lalu tempel di Pengaturan → Penyedia AI. Kunci disimpan aman di Script Properties dan hanya tampil tersamar.
      <button type="button" class="btn btn-sm btn-primary ms-1" data-action="goto-ai">Atur Penyedia AI</button></span></div>`}
    <div class="bento cp-bento">
    <div class="tile lg-12 cp-tile"><div class="panel-head"><div><h2 class="section-title">Capaian Pembelajaran (CP)</h2><p class="panel-sub">Tempel CP dari dokumen Kurikulum Merdeka, satu kartu per elemen.</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="cp-tambah"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah CP</button></div>
      ${d.cp.length ? `<div class="cp-list">${d.cp.map(c => `<article class="cp-card">
        <div class="cp-head"><div><h3>${escapeHtml(c.elemen || 'Tanpa elemen')}</h3><span class="cp-meta">Fase ${escapeHtml(c.fase)} · ${c.jumlahTP} TP</span></div>
          <div class="cp-aksi"><button type="button" class="btn-icon" data-action="cp-ubah" data-id="${escapeHtml(c.id)}" data-tip="Ubah CP" aria-label="Ubah CP · ${escapeHtml(c.elemen)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
            <button type="button" class="btn-icon" data-action="cp-hapus" data-id="${escapeHtml(c.id)}" data-tip="Hapus CP" aria-label="Hapus CP · ${escapeHtml(c.elemen)}"><i class="bi bi-trash" aria-hidden="true"></i></button></div></div>
        <p class="cp-teks">${escapeHtml(c.teks)}</p>
        <button type="button" class="btn btn-primary btn-sm cp-ai" data-action="cp-turunkan" data-id="${escapeHtml(c.id)}"><i class="bi bi-stars" aria-hidden="true"></i> Turunkan TP dengan AI</button></article>`).join('')}</div>`
        : '<div id="cpKosong"></div>'}</div>
    <div class="tile lg-12 cp-tile"><div class="panel-head"><div><h2 class="section-title">Tujuan Pembelajaran (TP)</h2><p class="panel-sub">Pilih TP saat menambah atau mengubah kolom tugas di menu Nilai. Teks "Di rapor" dipakai untuk deskripsi.</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="tp-tambah"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah TP</button></div>
      ${d.tp.length ? Object.keys(grup).map(g => `<h3 class="tp-grup">${escapeHtml(g)} <span>${grup[g].length} TP</span></h3>
        <div class="table-responsive"><table class="table tbl-tp"><thead><tr><th class="tp-kode">Kode</th><th>Tujuan pembelajaran</th><th>Semester</th><th class="num">Tugas</th><th class="text-end">Aksi</th></tr></thead>
        <tbody>${grup[g].map(t => `<tr><td class="tp-kode" data-label="Kode"><span class="tp-tag">TP ${escapeHtml(t.kode)}</span></td>
          <td data-label="Tujuan pembelajaran"><span class="tp-des">${escapeHtml(t.deskripsi)}</span><small class="tp-frasa">Di rapor: ${escapeHtml(t.frasa)}${t.elemen ? ' · ' + escapeHtml(t.elemen) : ''}</small></td>
          <td data-label="Semester">${SEM[t.semester] || '–'}</td><td class="num" data-label="Tugas">${t.jumlahTugas ? `<span class="badge-st h">${t.jumlahTugas} tugas</span>` : '<span class="badge-st neutral">belum dipakai</span>'}</td>
          <td class="text-end" data-label="Aksi"><div class="row-actions"><button type="button" class="btn-icon" data-action="tp-ubah" data-id="${escapeHtml(t.id)}" data-tip="Ubah TP" aria-label="Ubah TP ${escapeHtml(t.kode)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
            <button type="button" class="btn-icon" data-action="tp-hapus" data-id="${escapeHtml(t.id)}" data-tip="Hapus TP" aria-label="Hapus TP ${escapeHtml(t.kode)}"><i class="bi bi-trash" aria-hidden="true"></i></button></div></td></tr>`).join('')}</tbody></table></div>`).join('')
        : '<div id="tpKosong"></div>'}</div></div>`;
  if (!d.cp.length) showState('cpKosong', 'empty', { icon: 'bi-journal-text', title: 'Belum ada CP', text: 'Salin CP mata pelajaran ini (per elemen) dari dokumen Kurikulum Merdeka, lalu tempel di sini.', actionLabel: 'Tambah CP', onAction: () => openCPForm() });
  if (!d.tp.length) showState('tpKosong', 'empty', { icon: 'bi-bullseye', title: 'Belum ada TP', text: d.cp.length ? 'Tekan "Turunkan TP dengan AI" pada kartu CP di atas, periksa hasilnya, lalu simpan.' : 'Isi CP dulu, lalu turunkan menjadi TP.' });
  if (state.cp.tab === 'deskripsi') loadDeskripsi();
}
document.addEventListener('change', e => {
  if (e.target.id === 'cpMapel') { state.cp.idMapel = e.target.value; state.cp.idKelas = ''; el('cpBody').dataset.loaded = ''; loadCapaian(); }
  if (e.target.id === 'cpKelas') { state.cp.idKelas = e.target.value; loadDeskripsi(); }
});
{
  const setTabLama = setTab;
  setTab = function (group, pane) {
    setTabLama(group, pane);
    if (group === 'cp') { state.cp.tab = pane; el('cpKelasWrap').hidden = pane !== 'deskripsi'; if (pane === 'deskripsi' && state.cp.data) loadDeskripsi(); }
    if (group === 'set' && pane === 'ai') pasangPanelAi();
  };
}
function openCPForm(c = null) {
  const d = state.cp.data;
  openFormModal({
    title: c ? 'Ubah CP' : 'Tambah CP', saveLabel: c ? 'Simpan' : 'Tambah CP',
    bodyHtml: `<div class="row g-3">
      <div class="col-md-8"><label class="form-label" for="cpElemen">Elemen</label><input class="form-control" id="cpElemen" list="cpElemenList" maxlength="80" value="${escapeHtml(c ? c.elemen : '')}" placeholder="Contoh: Bilangan">
        <datalist id="cpElemenList">${ELEMEN_MTK.map(x => `<option value="${x}">`).join('')}</datalist></div>
      <div class="col-md-4"><label class="form-label" for="cpFase">Fase</label><select class="form-select" id="cpFase">${['D', 'C', 'E', 'F'].map(f => `<option value="${f}" ${(c ? c.fase : 'D') === f ? 'selected' : ''}>Fase ${f}${f === 'D' ? ' (SMP)' : ''}</option>`).join('')}</select></div>
      <div class="col-12"><label class="form-label" for="cpTeks">Teks CP</label><textarea class="form-control" id="cpTeks" rows="8" maxlength="4000" placeholder="Tempel teks CP di sini, misalnya: Di akhir fase D, peserta didik dapat membaca, menulis, dan membandingkan bilangan bulat…">${escapeHtml(c ? c.teks : '')}</textarea>
        <div class="form-text">Satu kartu per elemen membuat hasil AI lebih rapi. Maksimal 4000 huruf.</div></div></div>`,
    onSubmit: async (form, btn, m) => {
      const teks = el('cpTeks').value.trim();
      if (teks.length < 20) { setFieldError(el('cpTeks'), 'Tempel teks CP (minimal 20 huruf).'); return; }
      setBusy(btn, true);
      try {
        await callApi('saveCP', { id: c ? c.id : null, idMapel: d.idMapel, elemen: el('cpElemen').value.trim(), fase: el('cpFase').value, teks }, { sesudah: [['getCapaian', cpKunci()]] });
        m.hide(); showToast(c ? 'CP diubah' : 'CP ditambahkan', el('cpElemen').value.trim(), 'success'); loadCapaian();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}
function openTPForm(t = null) {
  const d = state.cp.data;
  openFormModal({
    title: t ? 'Ubah TP ' + t.kode : 'Tambah TP', saveLabel: t ? 'Simpan' : 'Tambah TP',
    bodyHtml: `<div class="row g-3">
      <div class="col-12"><label class="form-label" for="tpDes">Tujuan pembelajaran</label><textarea class="form-control" id="tpDes" rows="3" maxlength="400" placeholder="Peserta didik dapat …">${escapeHtml(t ? t.deskripsi : 'Peserta didik dapat ')}</textarea></div>
      <div class="col-12"><label class="form-label" for="tpFrasa">Teks di rapor</label><input class="form-control" id="tpFrasa" maxlength="120" value="${escapeHtml(t ? t.frasa : '')}" placeholder="Contoh: operasi hitung bilangan bulat">
        <div class="form-text">Melengkapi kalimat: "Menunjukkan penguasaan yang baik dalam <b>…</b>".</div></div>
      <div class="col-md-4"><label class="form-label" for="tpTingkat">Kelas</label><select class="form-select" id="tpTingkat"><option value="">–</option>${[7, 8, 9].map(x => `<option value="${x}" ${t && t.tingkat === x ? 'selected' : ''}>Kelas ${x}</option>`).join('')}</select></div>
      <div class="col-md-4"><label class="form-label" for="tpSem">Semester</label><select class="form-select" id="tpSem"><option value="">–</option><option value="1" ${t && t.semester === 1 ? 'selected' : ''}>Ganjil</option><option value="2" ${t && t.semester === 2 ? 'selected' : ''}>Genap</option></select></div>
      <div class="col-md-4"><label class="form-label" for="tpCP">CP</label><select class="form-select" id="tpCP"><option value="">–</option>${d.cp.map(c => `<option value="${escapeHtml(c.id)}" ${t && t.idCP === c.id ? 'selected' : ''}>${escapeHtml(c.elemen || 'Tanpa elemen')}</option>`).join('')}</select></div></div>`,
    onSubmit: async (form, btn, m) => {
      const des = el('tpDes').value.trim();
      if (des.length < 10) { setFieldError(el('tpDes'), 'Tulis tujuan pembelajaran (minimal 10 huruf).'); return; }
      setBusy(btn, true);
      try {
        await callApi('saveTP', { id: t ? t.id : null, idMapel: d.idMapel, deskripsi: des, frasa: el('tpFrasa').value.trim(), tingkat: el('tpTingkat').value, semester: el('tpSem').value, idCP: el('tpCP').value }, { sesudah: [['getCapaian', cpKunci()]] });
        m.hide(); showToast(t ? 'TP diubah' : 'TP ditambahkan', '', 'success'); loadCapaian();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
}
/** Cadangan tanpa AI: pecah kalimat CP per kemampuan menjadi draf TP. */
function pecahCP(teks, tingkat) {
  const bersih = String(teks).replace(/\s+/g, ' ').replace(/^.*?fase\s+[a-f],?\s*/i, '').replace(/^peserta didik\s+(dapat|mampu)\s*/i, '');
  return bersih.split(/;|\.\s+|\.$|,\s*(?:serta|dan)?\s*(?=dapat\s|mampu\s)/i).map(x => x.trim().replace(/^(dan|serta)\s+/i, '').replace(/^(peserta didik\s+)?(dapat|mampu)\s+/i, '').trim())
    .filter(x => x.length >= 12).slice(0, 15).map(x => ({ deskripsi: 'Peserta didik dapat ' + x.replace(/[.,;:]+$/, ''), frasa: x.replace(/[.,;:]+$/, '').split(' ').slice(0, 8).join(' '), tingkat: tingkat || '', semester: '' }));
}
function tingkatUmum() {
  const d = state.cp.data, n = {}; d.kelas.filter(k => k.idMapel === d.idMapel && k.tingkat).forEach(k => { n[k.tingkat] = (n[k.tingkat] || 0) + 1; });
  const urut = Object.keys(n).sort((a, b) => n[b] - n[a]); return urut.length === 1 ? Number(urut[0]) : '';
}
function openTurunkan(c) {
  const d = state.cp.data; let draf = null, info = '';
  const fase1 = () => `<p class="small text-muted mb-2"><b>${escapeHtml(c.elemen || 'CP')}</b> · Fase ${escapeHtml(c.fase)}</p><blockquote class="cp-kutip">${escapeHtml(potongTeks(c.teks, 420))}</blockquote>
    <div class="row g-3"><div class="col-md-5"><label class="form-label" for="trTingkat">TP untuk</label><select class="form-select" id="trTingkat">
      <option value="">Kelas 7, 8, dan 9</option>${[7, 8, 9].map(x => `<option value="${x}" ${tingkatUmum() === x ? 'selected' : ''}>Kelas ${x} saja</option>`).join('')}</select></div>
    <div class="col-md-7"><label class="form-label" for="trCatatan">Catatan untuk AI <span class="text-muted">(opsional)</span></label><input class="form-control" id="trCatatan" maxlength="300" placeholder="Contoh: maksimal 6 TP, urut seperti buku paket"></div></div>
    <p class="info-note mt-3 mb-0"><i class="bi bi-stars" aria-hidden="true"></i><span>${d.ai.siap ? 'AI menyusun usulan TP dalam ±10–30 detik. Hasilnya bisa Anda periksa dan ubah sebelum disimpan.' : 'Kunci API AI belum diisi. Anda tetap bisa memecah CP tanpa AI, lalu merapikan hasilnya.'}</span></p>
    <div id="trGalat"></div>
    <div class="d-flex justify-content-end mt-3"><button type="button" class="btn btn-link btn-sm" data-tr="pecah"><i class="bi bi-scissors" aria-hidden="true"></i> Pecah tanpa AI</button></div>`;
  const fase2 = () => `<p class="small text-muted mb-2">${info} Hapus centang TP yang tidak dipakai. Semua teks bisa diubah.</p>
    <div class="tr-list">${draf.map((t, i) => `<div class="tr-item"><label class="tr-cek"><input type="checkbox" class="form-check-input" data-tr-cek="${i}" checked aria-label="Pakai TP ${i + 1}"><b>${i + 1}</b></label>
      <div class="tr-isi"><textarea class="form-control form-control-sm" rows="2" data-tr-des="${i}" aria-label="Tujuan pembelajaran ${i + 1}">${escapeHtml(t.deskripsi)}</textarea>
        <div class="tr-baris"><input class="form-control form-control-sm" data-tr-frasa="${i}" value="${escapeHtml(t.frasa)}" maxlength="120" aria-label="Teks di rapor TP ${i + 1}" placeholder="Teks di rapor">
          <select class="form-select form-select-sm" data-tr-tk="${i}" aria-label="Kelas TP ${i + 1}"><option value="">Kelas –</option>${[7, 8, 9].map(x => `<option value="${x}" ${t.tingkat === x ? 'selected' : ''}>Kelas ${x}</option>`).join('')}</select>
          <select class="form-select form-select-sm" data-tr-sm="${i}" aria-label="Semester TP ${i + 1}"><option value="">Semester –</option><option value="1" ${t.semester === 1 ? 'selected' : ''}>Ganjil</option><option value="2" ${t.semester === 2 ? 'selected' : ''}>Genap</option></select></div></div></div>`).join('')}</div>`;
  const tampil2 = (btn) => { el('formModalBody').innerHTML = fase2(); btn.textContent = `Simpan ${draf.length} TP`; btn.disabled = false; el('formModalTitle').textContent = 'Periksa TP · ' + (c.elemen || 'CP'); };
  const modal = openFormModal({
    title: 'Turunkan TP · ' + (c.elemen || 'CP'), saveLabel: d.ai.siap ? 'Turunkan dengan AI' : 'Pecah tanpa AI',
    bodyHtml: fase1(),
    onSubmit: async (form, btn, m) => {
      if (!draf) {
        if (!d.ai.siap) { draf = pecahCP(c.teks, el('trTingkat').value ? Number(el('trTingkat').value) : ''); info = 'Hasil pecahan kalimat CP (tanpa AI).'; if (!draf.length) { el('trGalat').innerHTML = '<p class="text-danger small mt-2">CP terlalu pendek untuk dipecah. Tambah TP manual.</p>'; draf = null; return; } return tampil2(btn); }
        const tk = el('trTingkat').value, catatan = el('trCatatan').value.trim();
        setBusy(btn, true);
        el('formModalBody').insertAdjacentHTML('beforeend', '<div class="tr-muat" id="trMuat"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span> AI sedang menyusun TP… tunggu sebentar.</div>');
        try {
          const r = await callApi('turunkanTP', { idCP: c.id, tingkat: tk, catatan }, { batasMs: 120000 });
          draf = r.draf; info = `Usulan dari ${escapeHtml(r.penyedia)} · ${escapeHtml(r.model)} (${formatDesimal(r.ms / 1000)} dtk).`;
          setBusy(btn, false); tampil2(btn);
        } catch (e) {
          setBusy(btn, false); const mu = el('trMuat'); if (mu) mu.remove();
          el('trGalat').innerHTML = `<div class="info-note warn-note mt-3 mb-0"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><span>${escapeHtml(e.message)}</span></div>`;
        }
        return;
      }
      const items = draf.map((t, i) => ({ i, cek: document.querySelector(`[data-tr-cek="${i}"]`) })).filter(x => x.cek && x.cek.checked).map(({ i }) => ({
        deskripsi: document.querySelector(`[data-tr-des="${i}"]`).value.trim(), frasa: document.querySelector(`[data-tr-frasa="${i}"]`).value.trim(),
        tingkat: document.querySelector(`[data-tr-tk="${i}"]`).value, semester: document.querySelector(`[data-tr-sm="${i}"]`).value }));
      if (!items.length) return showToast('Centang minimal satu TP', '', 'warning');
      if (items.some(x => x.deskripsi.length < 10)) return showToast('Ada TP yang terlalu pendek', 'Lengkapi atau hapus centangnya.', 'warning');
      setBusy(btn, true);
      try { const r = await callApi('simpanTPBanyak', { idMapel: d.idMapel, idCP: c.id, items }, { sesudah: [['getCapaian', cpKunci()]] }); m.hide(); showToast(r.jumlah + ' TP disimpan', 'Pilih TP ini saat menambah kolom tugas di menu Nilai.', 'success'); loadCapaian(); }
      catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  const body = el('formModalBody');
  body.onclick = e => {
    if (e.target.closest('[data-tr="pecah"]')) { draf = pecahCP(c.teks, el('trTingkat') && el('trTingkat').value ? Number(el('trTingkat').value) : ''); info = 'Hasil pecahan kalimat CP (tanpa AI).';
      if (!draf.length) { draf = null; el('trGalat').innerHTML = '<p class="text-danger small mt-2">CP terlalu pendek untuk dipecah. Tambah TP manual.</p>'; return; }
      tampil2(el('formModalSave')); }
    const cek = e.target.closest('[data-tr-cek]'); if (cek) { const n = document.querySelectorAll('[data-tr-cek]:checked').length; el('formModalSave').textContent = `Simpan ${n} TP`; }
  };
  el('formModal').addEventListener('hidden.bs.modal', () => { body.onclick = null; }, { once: true });
  return modal;
}

/* Deskripsi rapor per kelas */
function loadDeskripsi() {
  const box = el('dkBody');
  if (!state.cp.idKelas) { box.dataset.loaded = '1'; return showNoKelas('dkBody'); }
  if (!box.dataset.loaded) showLoading('dkBody', 'table', 6);
  callApi('getDeskripsiKelas', { idKelas: state.cp.idKelas, idMapel: state.cp.idMapel }).then(renderDeskripsi).catch(err => handleLoadError('dkBody', err, loadDeskripsi));
}
function renderDeskripsi(d) {
  state.cp.dk = d;
  const box = el('dkBody'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  const T = d.template, k = (state.cp.data.kelas.find(x => x.id === state.cp.idKelas) || {}).nama || '';
  const tpl = `<details class="dk-tpl"><summary><i class="bi bi-chat-square-text" aria-hidden="true"></i> Atur kalimat deskripsi</summary>
    <div class="row g-3 mt-1"><div class="col-12"><label class="form-label" for="dkAtas">TP tertinggi yang tuntas</label><input class="form-control" id="dkAtas" maxlength="200" value="${escapeHtml(T.atas)}"></div>
      <div class="col-md-6"><label class="form-label" for="dkBawah">TP di bawah KKM</label><input class="form-control" id="dkBawah" maxlength="200" value="${escapeHtml(T.bawah)}"></div>
      <div class="col-md-6"><label class="form-label" for="dkNaik">TP terendah bila semua tuntas</label><input class="form-control" id="dkNaik" maxlength="200" value="${escapeHtml(T.naik)}"></div>
      <div class="col-12 d-flex flex-wrap gap-2 align-items-center justify-content-between"><span class="form-text m-0">Wajib memuat <code>{tp}</code>. Boleh memakai <code>{nama}</code>, misalnya "Ananda {nama} menunjukkan …".</span>
        <button type="button" class="btn btn-primary btn-sm" data-action="dk-tpl-simpan">Simpan kalimat</button></div></div></details>`;
  if (!d.tp.length) {
    box.innerHTML = tpl + '<div id="dkKosong"></div>';
    return showState('dkKosong', 'empty', d.jumlahTPMapel
      ? { icon: 'bi-journal-check', title: 'Kolom tugas belum dipilihkan TP', text: `Buka Nilai ${k}, ubah kolom tugas yang sudah dinilai, lalu pilih TP-nya. Deskripsi muncul otomatis.`, actionLabel: 'Buka Nilai', actionIcon: 'bi-journal-check', onAction: () => { state.pick.idKelas = state.cp.idKelas; state.pick.idMapel = state.cp.idMapel; state.pickManual = isoToday() + '|23:59'; navigateTo('nilai'); } }
      : { icon: 'bi-bullseye', title: 'Belum ada TP', text: 'Isi CP lalu turunkan TP di tab CP & TP.', actionLabel: 'Buka CP & TP', actionIcon: 'bi-bullseye', onAction: () => setTab('cp', 'tp') });
  }
  const sel = (sw, t) => { const v = sw.nilaiTP[t.id]; return v == null ? '–' : `<span class="${v < sw.kkm ? 'dk-kurang' : ''}">${formatDesimal(v)}</span>`; };
  box.innerHTML = tpl + `<div class="dk-bar"><div class="dk-info">${d.tp.length} TP dinilai lewat tugas${d.tugasTanpaTP ? ` · <span class="text-warning-emphasis">${d.tugasTanpaTP} kolom tugas belum dipilihkan TP</span>` : ''}${d.contoh ? ' · Kelas Contoh' : ''}</div>
      <div class="dk-aksi"><button type="button" class="btn btn-secondary btn-sm" data-action="dk-salin-semua"><i class="bi bi-clipboard" aria-hidden="true"></i> Salin semua untuk e-Rapor</button>
        ${d.contoh ? '' : '<button type="button" class="btn btn-primary btn-sm" data-action="dk-excel"><i class="bi bi-download" aria-hidden="true"></i> Unduh Excel</button>'}</div></div>
    <div class="table-card"><div class="table-responsive"><table class="table tbl-dk"><thead><tr><th class="no-col">No</th><th>Nama Siswa</th>
      ${d.tp.map(t => `<th class="num" title="${escapeHtml(t.deskripsi)} (tugas ${escapeHtml(t.tugas.join(', '))})">TP ${escapeHtml(t.kode)}</th>`).join('')}${d.contoh ? '' : '<th class="num">Nilai akhir</th>'}<th>Deskripsi capaian</th><th class="text-end"><span class="visually-hidden">Salin</span></th></tr></thead>
      <tbody>${d.siswa.map((sw, i) => `<tr><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(sw.nama)}</span>${sw.kkmKhusus != null ? `<small class="text-muted"> KKM ${sw.kkmKhusus}</small>` : ''}</td>
        ${d.tp.map(t => `<td class="num" data-label="TP ${escapeHtml(t.kode)}">${sel(sw, t)}</td>`).join('')}${d.contoh ? '' : `<td class="num" data-label="Nilai akhir">${sw.nilaiAkhir == null ? '–' : formatAngka(Math.round(sw.nilaiAkhir))}</td>`}
        <td class="dk-teks" data-label="Deskripsi">${sw.deskripsi ? escapeHtml(sw.deskripsi) : '<span class="text-muted">Belum ada nilai tugas ber-TP</span>'}</td>
        <td class="text-end dk-salin" data-label="Salin deskripsi"><button type="button" class="btn-icon" data-action="dk-salin" data-id="${escapeHtml(sw.id)}" data-tip="Salin deskripsi" aria-label="Salin deskripsi · ${escapeHtml(sw.nama)}" ${sw.deskripsi ? '' : 'disabled'}><i class="bi bi-clipboard" aria-hidden="true"></i></button></td></tr>`).join('')}</tbody></table></div></div>
    <p class="dk-ket">Nilai TP = rata-rata kolom tugas yang memakai TP itu (tugas yang belum dikumpulkan dihitung 0). Angka merah di bawah KKM siswa.</p>`;
}

/* Penyedia AI (Pengaturan) */
{
  const renderSettingsLama = renderSettings;
  renderSettings = function (data) {
    renderSettingsLama(data);
    const box = el('settingsBody');
    if (!box.querySelector('[data-tabpane="set-ai"]')) box.insertAdjacentHTML('beforeend', `<div data-tabpane="set-ai" hidden><div class="set-card"><div class="set-section">
      <h3>Penyedia AI</h3><p class="panel-sub">Dipakai untuk menurunkan CP menjadi TP. Cukup isi kunci <b>Google Gemini</b> (gratis): buka <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> → <i>Create API key</i>, salin, tempel di kartu Google Gemini, lalu Simpan. Kunci disimpan di Script Properties dan hanya tampil tersamar. Penyedia lain opsional sebagai cadangan bila kuota Gemini habis.</p>
      <div id="panelAi"></div></div></div></div>`);
    setTab('set', state.setTab);
  };
}
let aiTerpasang = null;
function pasangPanelAi() {
  const box = el('panelAi'); if (!box || !window.AiSetup) return;
  if (aiTerpasang && aiTerpasang.box === box) { aiTerpasang.ui.muatUlang(); return; }
  const ui = AiSetup.pasang(box, {
    api: async (aksi, data) => { try { const r = await API.panggil(aksi, data || {}); return { success: true, data: r && r.data !== undefined ? r.data : r, message: (r && r.pesan) || '' }; } catch (e) { return { success: false, message: e.message || 'Gagal.' }; } },
    toast: (pesan, jenis) => showToast(pesan, '', jenis === 'ok' ? 'success' : jenis === 'bad' ? 'error' : 'warning'),
    konfirmasi: (html, op) => confirmDialog({ title: (op && op.judul) || 'Konfirmasi', message: String(html).replace(/<[^>]+>/g, ''), confirmLabel: (op && op.ok) || 'Ya', danger: !!(op && op.bahaya) }),
    ikon: n => ({ naik: 'bi-arrow-up', turun: 'bi-arrow-down', uji: 'bi-lightning-charge', ubah: 'bi-pencil', hapus: 'bi-trash', tambah: 'bi-plus-lg', muat: 'bi-arrow-clockwise', tautan: 'bi-box-arrow-up-right', info: 'bi-info-circle' }[n]
      ? `<i class="bi ${({ naik: 'bi-arrow-up', turun: 'bi-arrow-down', uji: 'bi-lightning-charge', ubah: 'bi-pencil', hapus: 'bi-trash', tambah: 'bi-plus-lg', muat: 'bi-arrow-clockwise', tautan: 'bi-box-arrow-up-right', info: 'bi-info-circle' })[n]}" aria-hidden="true"></i>` : ''),
    saatBerubah: () => { Data.hapusSemua(); }
  });
  aiTerpasang = { box, ui };
}

/* Rapor: capaian per TP + deskripsi */
{
  const renderRaporLama = renderRapor;
  renderRapor = function (d) {
    renderRaporLama(d);
    const c = d.capaian, isi = el('raporIsi'); if (!c || !c.tp || !c.tp.length || !isi) return;
    const blok = `<section class="rapor-capaian"><h3 class="section-title">Capaian tujuan pembelajaran</h3>
      <div class="table-responsive"><table class="table tbl-rapor-tp"><thead><tr><th>TP</th><th>Tujuan pembelajaran</th><th class="num">Nilai</th></tr></thead>
      <tbody>${c.tp.map(t => `<tr><td><span class="tp-tag">TP ${escapeHtml(t.kode)}</span></td><td>${escapeHtml(t.deskripsi)}</td><td class="num"><b class="${t.nilai != null && t.nilai < d.kkm ? 'dk-kurang' : ''}">${formatDesimal(t.nilai)}</b></td></tr>`).join('')}</tbody></table></div>
      ${c.deskripsi ? `<p class="rapor-deskripsi"><b>Deskripsi:</b> ${escapeHtml(c.deskripsi)}</p>` : ''}</section>`;
    const charts = isi.querySelector('.rapor-charts');
    if (charts) charts.insertAdjacentHTML('beforebegin', blok); else isi.insertAdjacentHTML('beforeend', blok);
  };
}

/* Remedial dari halaman Nilai */
async function remidiDariNilai(b) {
  if (state.nilai.dirty) return showToast('Simpan nilai dulu', 'Nilai yang baru diketik belum disimpan.', 'warning');
  setBusy(b, true);
  try {
    const d = await callApi('getRemedial', nilKey()); state.remedial = d;
    const s = findBy(d.siswa, b.dataset.id); if (!s) return showToast('Siswa tidak ditemukan', '', 'warning');
    openRemedialForm(s, 'remedial', () => loadNilai());
  } catch (e) { handleWriteError(e); } finally { setBusy(b, false); }
}

Object.assign(ACTIONS, {
  'nil-filter': (b, e) => { if (e) e.preventDefault(); state.nilFilter = b.dataset.f; segarkanHasilNilai(); },
  'nil-remidi': b => remidiDariNilai(b),
  'perhatian-semua': () => {
    const ph = (state.dashData || {}).perhatian || [];
    openFormModal({ title: `Siswa perlu perhatian (${ph.length})`, hideFooter: true, bodyHtml: `<ul class="list-rows rows-pad ph-semua">${ph.map(barisPerhatian).join('')}</ul>` });
  },
  'goto-ai': () => { state.setTab = 'ai'; navigateTo('pengaturan'); },
  'cp-tambah': () => openCPForm(),
  'cp-ubah': b => openCPForm(findBy(state.cp.data.cp, b.dataset.id)),
  'cp-hapus': async b => {
    const c = findBy(state.cp.data.cp, b.dataset.id);
    if (!await confirmDialog({ title: `Hapus CP ${c.elemen || ''}?`, message: c.jumlahTP ? `${c.jumlahTP} TP dari CP ini tetap disimpan (tidak ikut terhapus).` : 'CP ini belum punya TP.', confirmLabel: 'Hapus CP' })) return;
    try { await callApi('deleteCP', { id: c.id }, { sesudah: [['getCapaian', cpKunci()]] }); showToast('CP dihapus', '', 'success'); loadCapaian(); } catch (e) { handleWriteError(e); }
  },
  'cp-turunkan': b => openTurunkan(findBy(state.cp.data.cp, b.dataset.id)),
  'tp-tambah': () => openTPForm(),
  'tp-ubah': b => openTPForm(findBy(state.cp.data.tp, b.dataset.id)),
  'tp-hapus': async b => {
    const t = findBy(state.cp.data.tp, b.dataset.id);
    if (!await confirmDialog({ title: `Hapus TP ${t.kode}?`, message: t.jumlahTugas ? `${t.jumlahTugas} kolom tugas akan dilepas dari TP ini. Nilai tugasnya tetap.` : 'TP ini belum dipakai kolom tugas mana pun.', confirmLabel: 'Hapus TP' })) return;
    try { await callApi('deleteTP', { id: t.id }, { sesudah: [['getCapaian', cpKunci()]] }); showToast('TP dihapus', '', 'success'); loadCapaian(); } catch (e) { handleWriteError(e); }
  },
  'dk-tpl-simpan': async b => {
    const v = { atas: el('dkAtas').value.trim(), bawah: el('dkBawah').value.trim(), naik: el('dkNaik').value.trim() };
    const salah = Object.entries({ dkAtas: v.atas, dkBawah: v.bawah, dkNaik: v.naik }).find(([, x]) => !x.includes('{tp}'));
    if (salah) return setFieldError(el(salah[0]), 'Kalimat harus memuat {tp}.');
    setBusy(b, true);
    try { await callApi('saveDeskripsiTemplate', v, { sesudah: [['getDeskripsiKelas', { idKelas: state.cp.idKelas, idMapel: state.cp.idMapel }]] }); showToast('Kalimat deskripsi disimpan', '', 'success'); loadDeskripsi(); } catch (e) { handleWriteError(e); } finally { setBusy(b, false); }
  },
  'dk-salin': b => { const s = findBy(state.cp.dk.siswa, b.dataset.id); if (s && s.deskripsi) salinTeks(s.deskripsi, 'Deskripsi ' + s.nama); },
  'dk-salin-semua': () => {
    const d = state.cp.dk; if (!d) return;
    const baris = [['No', 'NISN', 'Nama', 'Nilai Akhir', 'Deskripsi Capaian'].join('\t')].concat(d.siswa.map((s, i) => [i + 1, s.nisn, s.nama, s.nilaiAkhir == null ? '' : Math.round(s.nilaiAkhir), (s.deskripsi || '').replace(/\t|\n/g, ' ')].join('\t')));
    salinTeks(baris.join('\n'), 'Deskripsi ' + d.siswa.length + ' siswa');
  },
  'dk-excel': async b => {
    setBusy(b, true);
    try { const r = await callApi('exportRekap', { idKelas: state.cp.idKelas, idMapel: state.cp.idMapel, format: 'xlsx', rentang: 'semester', tab: 'nilai' }, { batasMs: 120000 });
      showToast('Laporan Excel siap', 'Lembar "Deskripsi Capaian" berisi nilai per TP dan deskripsi.', 'success'); unduhBase64(r.base64, r.namaBerkas, r.mimeType);
    } catch (e) { handleWriteError(e); } finally { setBusy(b, false); }
  }
});

/* v1.6.1 Sidebar berlayar pendek: menu aktif selalu terlihat bila daftar menu perlu digulir. */
window.addEventListener('hashchange', () => requestAnimationFrame(() => {
  const nav = document.querySelector('.sidebar-nav'), a = nav && nav.querySelector('.nav-link.active');
  if (!a || nav.scrollHeight <= nav.clientHeight) return;
  const n = nav.getBoundingClientRect(), r = a.getBoundingClientRect();
  if (r.top < n.top) nav.scrollTop -= n.top - r.top + 4; else if (r.bottom > n.bottom) nav.scrollTop += r.bottom - n.bottom + 4;
}));

/* v1.6.1 (turbo2) Sesudah masuk: data halaman utama diambil diam-diam saat idle dalam 1 batch,
   sehingga Absensi, Keaktifan, Nilai, CP & TP, dan Rekap terbuka tanpa menunggu server. */
function prefetchHalamanUtama() {
  if (!Sesi.token || DEMO) return;
  Promise.all([callApi('getKelasMapel', {}, { diam: true }), callApi('getJadwal', {}, { diam: true }).catch(() => null)]).then(([km, j]) => {
    if (!km || !km.kelas || !km.kelas.length) return;
    let p = state.pick && state.pick.idKelas ? { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel } : null;
    if (!p) {
      const slot = j && j.baris ? slotJadwal(j.baris) : null, ks = slot && km.kelas.find(k => k.id === slot.idKelas);
      p = ks ? { idKelas: slot.idKelas, idMapel: slot.idMapel } : { idKelas: km.kelas[0].id, idMapel: km.kelas[0].idMapel };
    }
    const ct = (km.kelas.find(k => k.id === p.idKelas) || {}).contoh;
    const daftar = [].concat(muatHalaman('absensi', p), muatHalaman('keaktifan', p), muatHalaman('nilai', p), muatHalaman('capaian', p), ct ? [] : muatHalaman('rekap', p))
      .filter((x, i, a) => a.findIndex(y => y[0] === x[0] && JSON.stringify(y[1]) === JSON.stringify(x[1])) === i).slice(0, 10);
    Data.prefetch(daftar);
  }).catch(() => { });
}

// ════════════════════════════════════════════════════════
// v1.7 RUMUS NILAI KELAS (Aktif / Pasif): skor asli → pita nilai akhir
// Sama persis dengan server (Logika.gs) dan rumus acuan guru (rumus.js).
// ════════════════════════════════════════════════════════
const RUMUS_TIPE = {
  aktif: { pitaBawah: 75, pitaAtas: 95, acuanBawah: 45, acuanAtas: 90, targetMaju: 50, bobotTugas: 25, bobotUts: 20, bobotUas: 25, bobotKeaktifan: 20, bobotKehadiran: 10 },
  pasif: { pitaBawah: 72, pitaAtas: 90, acuanBawah: 40, acuanAtas: 85, targetMaju: 25, bobotTugas: 30, bobotUts: 25, bobotUas: 25, bobotKeaktifan: 10, bobotKehadiran: 10 }
};
const RUMUS_ANGKA = ['pitaBawah', 'pitaAtas', 'acuanBawah', 'acuanAtas', 'targetMaju', 'katrol', 'bobotTugas', 'bobotUts', 'bobotUas', 'bobotKeaktifan', 'bobotKehadiran'];
const RumusNilai = {
  dasar(tipe, dipilih = false) { const r = { tipe, dipilih, katrol: 0, nilaiKkm: true, ...RUMUS_TIPE[tipe] }; return this.lengkapi(r); },
  lengkapi(r) {
    r.bb = Math.min(100, r.pitaBawah + r.katrol); r.ba = Math.min(100, r.pitaAtas + r.katrol);
    r.bobot = { tugas: r.bobotTugas, uts: r.bobotUts, uas: r.bobotUas, keaktifan: r.bobotKeaktifan, kehadiran: r.bobotKehadiran };
    return r;
  },
  /** Skor asli → nilai akhir. Katrol menggeser pita; bila mentok 100, pita dipampatkan (bukan dipotong). */
  petakan(skor, r) {
    const bb = Math.min(100, r.pitaBawah + r.katrol), ba = Math.min(100, r.pitaAtas + r.katrol), w = ba - bb, e = 0.1 * w, lo = r.acuanBawah, hi = r.acuanAtas;
    if (skor <= lo) return bb + e * (skor / lo);
    if (skor >= hi) return ba - e + e * ((skor - hi) / (100 - hi));
    return bb + e + (w - 2 * e) * ((skor - lo) / (hi - lo));
  },
  keaktifan(maju, hadirEf, pertemuan, r) { return pertemuan > 0 ? Math.min(1, (maju || 0) / Math.max(1, Math.round(r.targetMaju / 100 * hadirEf))) * 100 : null; },
  /** Komponen yang belum ada (null) dilewati; bobot sisanya dinormalisasi. */
  skor(k, r) {
    let j = 0, b = 0;
    [[k.tugas, r.bobotTugas], [k.uts, r.bobotUts], [k.uas, r.bobotUas], [k.keaktifan, r.bobotKeaktifan], [k.kehadiran, r.bobotKehadiran]]
      .forEach(([v, w]) => { if (v != null && w > 0) { j += w * v; b += w; } });
    return b ? j / b : null;
  },
  cek(r) {
    const e = {};
    RUMUS_ANGKA.forEach(k => { if (r[k] == null || !Number.isFinite(r[k])) e[k] = 'Wajib angka.'; });
    if (Object.keys(e).length) return e;
    if (!(r.pitaBawah >= 0 && r.pitaBawah < r.pitaAtas)) e.pitaBawah = 'Harus di bawah batas atas.';
    if (!(r.pitaAtas <= 100 && r.pitaAtas > r.pitaBawah)) e.pitaAtas = 'Harus di atas batas bawah, maks. 100.';
    if (!(r.acuanBawah > 0 && r.acuanBawah < r.acuanAtas)) e.acuanBawah = 'Di atas 0 dan di bawah acuan atas.';
    if (!(r.acuanAtas < 100 && r.acuanAtas > r.acuanBawah)) e.acuanAtas = 'Di atas acuan bawah, di bawah 100.';
    if (!(r.targetMaju > 0 && r.targetMaju <= 100)) e.targetMaju = 'Isi 1–100%.';
    if (!(r.katrol >= -20 && r.katrol <= 30)) e.katrol = 'Isi -20 sampai +30.';
    else if (!(r.pitaBawah + r.katrol < 100)) e.katrol = 'Terlalu besar: pita mentok 100.';
    ['bobotTugas', 'bobotUts', 'bobotUas', 'bobotKeaktifan', 'bobotKehadiran'].forEach(k => { if (!(r[k] >= 0 && r[k] <= 100)) e[k] = '0–100.'; });
    const tb = r.bobotTugas + r.bobotUts + r.bobotUas + r.bobotKeaktifan + r.bobotKehadiran;
    if (Math.abs(tb - 100) > 0.01) e.bobot = `Total bobot ${formatDesimal(tb)}% (harus 100%).`;
    return e;
  }
};
const NAMA_TIPE = { aktif: 'Kelas Aktif', pasif: 'Kelas Pasif' };
function ringkasRumus(r) {
  if (!r) return '';
  const k = r.katrol ? ` · katrol ${r.katrol > 0 ? '+' : ''}${formatDesimal(r.katrol)}` : '';
  return `${r.dipilih === false ? '<span class="badge-st s">Belum dipilih</span> sementara ' : ''}<b>${NAMA_TIPE[r.tipe] || r.tipe}</b> · nilai akhir ${formatDesimal(r.bb)}–${formatDesimal(r.ba)}${k} · bobot T${r.bobotTugas}/UTS${r.bobotUts}/UAS${r.bobotUas}/K${r.bobotKeaktifan}/H${r.bobotKehadiran}`;
}
/** Formulir rumus (dipakai di halaman Nilai dan Pengaturan → Per kelas). */
function formRumusHtml(r, pre) {
  const v = k => r[k] == null ? '' : String(r[k]).replace('.', ',');
  const f = (k, label, satuan = '', bantu = '') => `<div class="rf-item"><label class="form-label" for="${pre}-${k}">${label}</label>
      <div class="${satuan ? 'input-suffix' : ''}"><input class="form-control" id="${pre}-${k}" data-rk="${k}" inputmode="decimal" autocomplete="off" value="${v(k)}">${satuan ? `<span aria-hidden="true">${satuan}</span>` : ''}</div>${bantu ? `<div class="form-text">${bantu}</div>` : ''}</div>`;
  const tipe = t => `<button type="button" class="tipe-btn" data-rumus-tipe="${t}" aria-pressed="${!!(r.dipilih !== false && r.tipe === t)}">
      <i class="bi ${t === 'aktif' ? 'bi-lightning-charge' : 'bi-book'}" aria-hidden="true"></i><span><b>${NAMA_TIPE[t]}</b><small>${t === 'aktif' ? 'Sering diskusi & maju · nilai 75–95' : 'Lebih banyak mendengarkan · nilai 72–90'}</small></span></button>`;
  return `<div class="rumus-form" data-rumus-form="${escapeHtml(pre)}" data-tipe="${escapeHtml(r.tipe)}">
    <div class="rumus-tipe" role="group" aria-label="Tipe kelas">${tipe('aktif')}${tipe('pasif')}</div>
    ${r.dipilih === false ? '<p class="rumus-belum"><i class="bi bi-info-circle" aria-hidden="true"></i> Tipe kelas belum dipilih. Sementara dihitung sebagai Kelas Aktif. Memilih tipe mengisi angka awal di bawah.</p>' : ''}
    <div class="rumus-grid">
      <fieldset><legend>Rentang nilai akhir</legend><div class="rf-row">${f('pitaBawah', 'Batas bawah')}${f('pitaAtas', 'Batas atas')}${f('katrol', 'Katrol kelas')}</div>
        <p class="rf-bantu">Katrol menggeser seluruh rentang, sama untuk semua siswa.</p></fieldset>
      <fieldset><legend>Acuan skor & keaktifan</legend><div class="rf-row">${f('acuanBawah', 'Acuan bawah')}${f('acuanAtas', 'Acuan atas')}${f('targetMaju', 'Target maju', '%')}</div>
        <p class="rf-bantu">Target maju = persen dari hadir efektif. Benar dan Salah sama-sama dihitung.</p></fieldset>
      <fieldset class="rf-bobot"><legend>Bobot skor asli</legend><div class="rf-row">${f('bobotTugas', 'Tugas', '%')}${f('bobotUts', 'UTS', '%')}${f('bobotUas', 'UAS', '%')}${f('bobotKeaktifan', 'Keaktifan', '%')}${f('bobotKehadiran', 'Kehadiran', '%')}</div>
        <p class="rf-total" data-rumus-total aria-live="polite"></p></fieldset>
    </div>
    <div class="form-check form-switch mt-2"><input class="form-check-input" type="checkbox" role="switch" id="${pre}-nilaiKkm" data-rk-kkm ${r.nilaiKkm !== false ? 'checked' : ''}>
      <label class="form-check-label" for="${pre}-nilaiKkm">Beri nilai KKM saja bagi siswa yang tidak mengumpulkan tugas sama sekali, tidak pernah maju, dan skornya di bawah KKM</label></div>
    <div class="rumus-pratinjau" data-rumus-pratinjau aria-live="polite"></div>
  </div>`;
}
function bacaRumusForm(fr, tandai) {
  const num = k => { const i = fr.querySelector(`[data-rk="${k}"]`), t = i ? i.value.trim().replace(',', '.') : ''; return t === '' ? null : Number(t); };
  const r = { tipe: fr.dataset.tipe === 'pasif' ? 'pasif' : 'aktif', nilaiKkm: !!(fr.querySelector('[data-rk-kkm]') || {}).checked };
  RUMUS_ANGKA.forEach(k => { r[k] = num(k); });
  const err = RumusNilai.cek(r);
  if (tandai) {
    fr.querySelectorAll('[data-rk]').forEach(i => setFieldError(i, err[i.dataset.rk] || ''));
    const t = fr.querySelector('[data-rumus-total]'); if (t && err.bobot) t.classList.add('bad');
  }
  const data = { tipe: r.tipe, nilaiKkm: r.nilaiKkm, pitaBawah: r.pitaBawah, pitaAtas: r.pitaAtas, acuanBawah: r.acuanBawah, acuanAtas: r.acuanAtas, targetMaju: r.targetMaju, katrol: r.katrol,
    bobot: { tugas: r.bobotTugas, uts: r.bobotUts, uas: r.bobotUas, keaktifan: r.bobotKeaktifan, kehadiran: r.bobotKehadiran } };
  return { ok: !Object.keys(err).length, data, err, r };
}
/** Total bobot + pratinjau: beberapa skor asli dipetakan ke nilai akhir dengan rumus yang sedang diisi. */
function segarkanRumusForm(fr) {
  if (!fr) return;
  const { ok, err, r } = bacaRumusForm(fr), t = fr.querySelector('[data-rumus-total]'), pv = fr.querySelector('[data-rumus-pratinjau]');
  const tb = ['bobotTugas', 'bobotUts', 'bobotUas', 'bobotKeaktifan', 'bobotKehadiran'].reduce((a, k) => a + (r[k] || 0), 0);
  if (t) { t.className = 'rf-total ' + (Math.abs(tb - 100) < 0.01 ? 'ok' : 'bad'); t.innerHTML = `<i class="bi ${Math.abs(tb - 100) < 0.01 ? 'bi-check-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i> Total bobot ${formatDesimal(tb)}%${Math.abs(tb - 100) < 0.01 ? '' : ' (harus 100%)'}`; }
  if (!pv) return;
  if (!ok) { pv.innerHTML = `<span class="text-muted small"><i class="bi bi-exclamation-circle" aria-hidden="true"></i> ${escapeHtml(Object.values(err)[0])}</span>`; return; }
  const kkm = Number((state.settings && state.settings.global && state.settings.global.kkm) || state.nilai.kkm || 70);
  const titik = [0, r.acuanBawah, kkm, r.acuanAtas, 100].filter((x, i, a) => a.indexOf(x) === i).sort((a, b) => a - b);
  pv.innerHTML = `<span class="rp-judul">Pratinjau: skor asli → nilai akhir</span><span class="rp-list">${titik.map(x => `<span class="rp-item${x === kkm ? ' is-kkm' : ''}"><b>${formatDesimal(x)}</b><i class="bi bi-arrow-right" aria-hidden="true"></i>${formatDesimal(Math.round(RumusNilai.petakan(x, r) * 10) / 10)}${x === kkm ? '<small>KKM</small>' : ''}</span>`).join('')}</span>`;
  const rk = fr.closest('.class-set') && fr.closest('.class-set').querySelector('[data-rumus-ringkas]');
  if (rk) rk.innerHTML = ringkasRumus(RumusNilai.lengkapi({ ...r, dipilih: !!fr.querySelector('[data-rumus-tipe][aria-pressed="true"]') }));
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-rumus-tipe]'); if (!b) return;
  const fr = b.closest('[data-rumus-form]'), t = b.dataset.rumusTipe, d = RUMUS_TIPE[t];
  fr.dataset.tipe = t; fr.dataset.ubah = '1';
  fr.querySelectorAll('[data-rumus-tipe]').forEach(x => x.setAttribute('aria-pressed', x === b));
  Object.keys(d).forEach(k => { const i = fr.querySelector(`[data-rk="${k}"]`); if (i) { i.value = String(d[k]).replace('.', ','); setFieldError(i, ''); } });
  const nb = fr.querySelector('.rumus-belum'); if (nb) nb.remove();
  segarkanRumusForm(fr);
});
document.addEventListener('input', e => {
  const fr = e.target.closest && e.target.closest('[data-rumus-form]'); if (!fr) return;
  fr.dataset.ubah = '1';
  if (e.target.classList.contains('is-invalid')) bacaRumusForm(fr, true);
  segarkanRumusForm(fr);
});
document.addEventListener('change', e => { const fr = e.target.closest && e.target.closest('[data-rumus-form]'); if (fr) fr.dataset.ubah = '1'; });

/** Halaman Nilai → "Atur rumus" / "Pilih tipe kelas". */
function openRumusKelas() {
  if (cegahBelumSimpan()) return;
  const R = state.nilai.rumus || RumusNilai.dasar('aktif'), nk = ((state.km && state.km.kelas || []).find(k => k.id === state.pick.idKelas) || {}).nama || 'kelas ini';
  openFormModal({
    title: `Rumus nilai · ${nk}`, saveLabel: 'Simpan rumus',
    bodyHtml: `<p class="small text-muted mb-3">Skor asli (0–100) dari tugas, UTS, UAS, keaktifan, dan kehadiran dipetakan ke rentang nilai akhir kelas ini. Siswa berskor lebih tinggi selalu mendapat nilai akhir lebih tinggi. Status tuntas tetap dari skor asli ≥ KKM.</p>${formRumusHtml(R, 'rm')}`,
    onSubmit: async (form, btn, m) => {
      const fr = form.querySelector('[data-rumus-form]'), r = bacaRumusForm(fr, true);
      if (!fr.querySelector('[data-rumus-tipe][aria-pressed="true"]')) return showToast('Pilih tipe kelas dulu', 'Kelas Aktif atau Kelas Pasif.', 'warning');
      if (!r.ok) return showToast('Rumus belum benar', Object.values(r.err)[0], 'warning');
      setBusy(btn, true);
      try {
        await callApi('saveRumusKelas', { idKelas: state.pick.idKelas, ...r.data }, { sesudah: [['getNilai', nilKey()]] });
        m.hide(); showToast('Rumus kelas disimpan', 'Nilai akhir kelas ini dihitung ulang.', 'success'); loadNilai();
      } catch (e) { handleWriteError(e); } finally { setBusy(btn, false); }
    }
  });
  segarkanRumusForm(document.querySelector('#formModalBody [data-rumus-form]'));
}
/** Keadilan (periksaUrutan): peringatan bila siswa berskor lebih rendah menyamai/melewati yang lebih tinggi. */
function tampilUrutanNilai(status) {
  const box = el('nilUrutan'), N = state.nilai; if (!box) return;
  if (kelasContoh() || !N.rumus) { box.innerHTML = ''; return; }
  const L = N.siswa.map(sw => ({ nama: sw.nama, ...status[sw.id] })).filter(x => x.raw != null && x.akhir != null);
  const urut = L.filter(x => !x.nilaiKkm).sort((a, b) => b.raw - a.raw), lewat = [], sama = [];
  for (let i = 1; i < urut.length; i++) {
    const a = urut[i - 1], b = urut[i];
    if (b.raw < a.raw && b.akhir > a.akhir) lewat.push(`${b.nama} (${formatDesimal(b.a)} → ${formatDesimal(b.akhir)}) melewati ${a.nama} (${formatDesimal(a.a)} → ${formatDesimal(a.akhir)})`);
    else if (b.a < a.a && b.akhir === a.akhir) sama.push(`${b.nama} dan ${a.nama}`);
  }
  const kkm = L.filter(x => x.nilaiKkm).map(x => x.nama), out = [];
  const tombol = label => N.terkunci ? '' : `<button type="button" class="btn btn-sm urut-btn" data-action="rumus-kelas">${label}</button>`;
  if (N.rumus.dipilih === false) out.push(`<div class="urut-note s"><i class="bi bi-ui-radios" aria-hidden="true"></i><span><b>Tipe kelas belum dipilih.</b> Nilai akhir sementara dihitung sebagai Kelas Aktif.</span>${tombol('Pilih tipe kelas')}</div>`);
  if (lewat.length) out.push(`<div class="urut-note a" role="alert"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><span><b>Urutan nilai tidak aman.</b> ${escapeHtml(lewat.slice(0, 3).join('; '))}${lewat.length > 3 ? ` dan ${lewat.length - 3} lainnya` : ''}. Periksa rumus kelas.</span>${tombol('Atur rumus')}</div>`);
  else if (urut.length >= 2) out.push(`<div class="urut-note h"><i class="bi bi-shield-check" aria-hidden="true"></i><span>Urutan adil: skor asli lebih tinggi selalu mendapat nilai akhir lebih tinggi.${sama.length ? ` ${sama.length} pasang siswa berselisih skor sangat tipis mendapat nilai akhir sama setelah dibulatkan 1 desimal.` : ''}</span></div>`);
  if (kkm.length) out.push(`<div class="urut-note i"><i class="bi bi-person-x" aria-hidden="true"></i><span><b>Nilai KKM (${N.kkm ?? 70})</b> untuk ${escapeHtml(kkm.slice(0, 5).join(', '))}${kkm.length > 5 ? ` dan ${kkm.length - 5} lainnya` : ''}: tidak mengumpulkan tugas sama sekali, tidak pernah maju, dan skor di bawah KKM.</span>${tombol('Atur rumus')}</div>`);
  box.innerHTML = out.join('');
}
/** Tombol "Susulan" di dialog tugas: isi S pada kolom tugas siswa itu (belum tersimpan sampai Simpan). */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-susulan]'); if (!b) return;
  const sw = (state.nilai.siswa || []).find(x => x.id === b.dataset.susulan), tid = b.dataset.tugasId; if (!sw || !tid) return;
  sw.tugasNilai[tid] = 'S';
  const inp = document.querySelector(`#tableNilai [data-tugas="${CSS.escape(tid)}"][data-id="${CSS.escape(sw.id)}"]`);
  if (inp) { inp.value = 'S'; setFieldError(inp, ''); }
  state.nilai.dirty = JSON.stringify(state.nilai.siswa) !== state.nilai.original;
  setSaveChip('nilSave', state.nilai.dirty ? 'dirty' : 'ok');
  segarkanTugasUI(); segarkanHasilNilai({ susun: false });
  b.disabled = true; b.innerHTML = '<i class="bi bi-check2" aria-hidden="true"></i> Ditandai';
  showToast('Ditandai susulan', `${sw.nama.split(' ')[0]} · tekan Simpan nilai untuk menyimpan`, 'success');
});
ACTIONS['rumus-kelas'] = () => openRumusKelas();
TULIS_TETAP.saveRumusKelas = ['getKelasMapel', 'getSiswaKelas', 'getAllConfig', 'getJadwal', 'getCapaian', 'getAbsensi', 'getKeaktifan', 'getJurnal', 'getDaftarJurnal'];

/* ---------- v1.7 mode demo: rumus kelas, susulan, nilai KKM ---------- */
mockDb.setting.global.kkm = 70;
mockDb.nilai[11][2] = null;
mockDb.rumus = { k8b: RumusNilai.dasar('pasif', true) };
const mockRumus = id => mockDb.rumus[id] ? RumusNilai.lengkapi({ ...mockDb.rumus[id] }) : RumusNilai.dasar('aktif');
mockSinkronTugas = function () {
  const din = mockDb.tugas.filter(t => mockDb.siswa.some(s => typeof (mockDb.nt[s.id] || {})[t.id] === 'number'));
  mockDb.siswa.forEach((s, i) => { const m = mockDb.nt[s.id] || {}, hit = din.filter(t => m[t.id] !== 'S');
    mockDb.nilai[i][0] = hit.length ? Math.round(hit.reduce((a, t) => a + (typeof m[t.id] === 'number' ? m[t.id] : 0), 0) / hit.length * 100) / 100 : null; });
};
{
  const rekapLama = mockRekap;
  mockRekap = function () {
    const r = rekapLama(), R = mockRumus('k8a'), kkmG = 70, din = mockDb.tugas.filter(t => mockDb.siswa.some(s => typeof (mockDb.nt[s.id] || {})[t.id] === 'number'));
    r.kkm = kkmG; r.rumus = R;
    r.siswa = r.siswa.map((x, i) => {
      const sw = mockDb.siswa[i], m = mockDb.nt[sw.id] || {}, hit = din.filter(t => m[t.id] !== 'S');
      const tg = din.length ? (hit.length ? hit.reduce((a, t) => a + (typeof m[t.id] === 'number' ? m[t.id] : 0), 0) / hit.length : null) : mockDb.nilai[i][0];
      const hadirEf = x.H + x.S + x.I, maju = x.benar + x.salah, kA = RumusNilai.keaktifan(maju, hadirEf, r.totalPertemuan, R), kH = Math.min(100, hadirEf / r.totalPertemuan * 100);
      let raw = RumusNilai.skor({ tugas: tg, uts: mockDb.nilai[i][1], uas: mockDb.nilai[i][2], keaktifan: kA, kehadiran: kH }, R);
      const adj = mockDb.adj.efektif ?? mockDb.adj.poin ?? 0; if (raw != null && adj) raw = Math.max(0, Math.min(100, raw + adj));
      const kkm = sw.kkmKhusus ?? kkmG, skor = raw == null ? null : Math.round(raw * 10) / 10, rem = (mockDb.remedial['remedial|' + sw.id] || {}).nilai;
      let akhir = raw == null ? null : Math.round(RumusNilai.petakan(raw, R) * 10) / 10, tuntas = skor == null ? null : skor >= kkm, via = false;
      if (tuntas === false && rem != null && rem >= kkm) { tuntas = true; via = true; }
      return { ...x, maju, hadirEfektif: hadirEf, skorKeaktifan: kA == null ? null : Math.round(kA * 10) / 10, skorAbsensi: Math.round(kH * 10) / 10, kAktif: kA, kHadir: kH,
        skorMentah: raw, nilaiAsli: skor, nilaiKatrol: null, nilaiAkhir: akhir, nilaiKkm: false, tuntas, viaRemedial: via, lewatKatrol: false, kkm, kkmKhusus: sw.kkmKhusus ?? null, remedial: rem ?? null };
    });
    r.urutan = { aman: true, dilewati: [], disamai: [], jumlahDisamai: 0, nilaiKkm: [] };
    return r;
  };
  const getNilaiV16 = MOCK.getNilai;
  MOCK.getNilai = p => {
    const d = getNilaiV16(p), rk = Object.fromEntries(mockRekap().siswa.map(x => [x.id, x]));
    d.kkm = 70; d.rumus = mockRumus(p.idKelas || 'k8a'); d.pertemuan = 18; d.naikKkm = true; d.urutan = mockRekap().urutan;
    d.bobot = { tugas: d.rumus.bobotTugas, uts: d.rumus.bobotUts, uas: d.rumus.bobotUas, keaktifan: d.rumus.bobotKeaktifan, absensi: d.rumus.bobotKehadiran };
    d.siswa.forEach(s => { const x = rk[s.id] || {}; s.tugasNilai = { ...(mockDb.nt[s.id] || {}) };
      s.hasil = { asli: x.nilaiAsli ?? null, akhir: x.nilaiAkhir ?? null, katrol: null, tuntas: x.tuntas ?? null, viaRemedial: !!x.viaRemedial, lewatKatrol: false, remedial: x.remedial ?? null,
        kkm: x.kkm ?? 70, skorAktif: x.skorKeaktifan ?? null, skorAbsen: x.skorAbsensi ?? null, kAktif: x.kAktif ?? null, kHadir: x.kHadir ?? null, maju: x.maju ?? 0, hadirEfektif: x.hadirEfektif ?? 0, nilaiKkm: false, skorMentah: x.skorMentah ?? null }; });
    return d;
  };
  MOCK.saveRumusKelas = p => {
    const r = { tipe: p.tipe === 'pasif' ? 'pasif' : 'aktif', dipilih: true, nilaiKkm: p.nilaiKkm !== false, pitaBawah: +p.pitaBawah, pitaAtas: +p.pitaAtas, acuanBawah: +p.acuanBawah, acuanAtas: +p.acuanAtas,
      targetMaju: +p.targetMaju, katrol: +p.katrol, bobotTugas: +p.bobot.tugas, bobotUts: +p.bobot.uts, bobotUas: +p.bobot.uas, bobotKeaktifan: +p.bobot.keaktifan, bobotKehadiran: +p.bobot.kehadiran };
    const e = RumusNilai.cek(r); if (Object.keys(e).length) throw apiError(Object.values(e)[0], 'VALIDATION');
    if (mockDb.kunci) throw apiError('Nilai kelas ini sudah dikunci. Buka kunci di halaman Nilai bila memang perlu mengubah.', 'LOCKED');
    mockDb.rumus[p.idKelas] = r; return { rumus: mockRumus(p.idKelas) };
  };
  const pengLama = MOCK.getPengaturan, simpanPengLama = MOCK.savePengaturan;
  MOCK.getPengaturan = () => { const d = pengLama(); d.global.kkm = mockDb.setting.global.kkm; d.perKelas = d.perKelas.map(pk => ({ ...pk, rumus: mockRumus(pk.idKelas) })); d.tipeRumus = RUMUS_TIPE; return d; };
  MOCK.savePengaturan = p => { (p.perKelas || []).forEach(pk => { if (pk.rumus) MOCK.saveRumusKelas({ idKelas: pk.idKelas, ...pk.rumus }); }); return simpanPengLama({ ...p, perKelas: (p.perKelas || []).map(({ rumus, ...x }) => x) }); };
  const dashV16 = MOCK.getDashboardData;
  MOCK.getDashboardData = () => { const d = dashV16();
    d.perhatian.forEach(x => (x.alasanList || []).forEach(a => { if (a.jenis === 'kkm') a.teks = a.teks.replace(/^Nilai (\d+) < KKM \d+$/, 'Skor $1 < KKM 70 · perlu remedial'); }));
    d.perhatian.forEach(x => { if (x.jenis === 'kkm') x.alasan = x.alasanList[0].teks; });
    d.ketuntasan = { tuntas: 108, katrol: 24, belum: 10 }; return d; };
}
