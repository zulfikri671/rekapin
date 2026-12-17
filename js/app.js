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
const APP_VERSI = '1.1.0';
const CFG = window.APP_CONFIG || {};
const DEMO = !CFG.GAS_API_URL || /GANTI|XXXX/.test(CFG.GAS_API_URL);
const USE_HASH = true;
/** Aksi baca: boleh diulang otomatis, digabung dalam batch, dan di-cache SWR. */
const BACA = new Set(['getAllConfig', 'getDashboardData', 'getKelasMapel', 'getSiswaKelas', 'getAbsensi', 'getKeaktifan', 'getNilai', 'getPengaturan', 'getRekap']);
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
      throw err instanceof ApiError ? err : new ApiError('JARINGAN', (err && err.message) || 'Koneksi gagal.');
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
const TULIS_TETAP = (() => { const t = ['getKelasMapel', 'getSiswaKelas', 'getPengaturan', 'getAllConfig']; return { saveAbsensi: t, saveKeaktifan: t, saveNilai: t, saveAgenda: ['getKelasMapel', 'getSiswaKelas', 'getAbsensi', 'getKeaktifan', 'getNilai', 'getRekap', 'getAllConfig'] }; })();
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
  if (!on) { b.hidden = false; b.classList.add('offline-bar'); b.textContent = 'Tidak ada koneksi. Data terakhir tetap bisa dilihat; perubahan belum bisa disimpan.'; }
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
  getAbsensi: () => ({ tersimpan: true, siswa: mockDb.siswa.map(s => ({ id: s.id, nama: s.nama, status: mockDb.absen[s.id] || 'H' })) }),
  saveAbsensi: p => { p.items.forEach(it => { if (it.status === 'H') delete mockDb.absen[it.idSiswa]; else mockDb.absen[it.idSiswa] = it.status; }); return { jumlah: p.items.length }; },
  getKeaktifan: () => ({ poinBenar: 2, poinSalah: 1, siswa: mockDb.siswa.map((s, i) => ({ id: s.id, nama: s.nama, jenis: mockDb.aktif[s.id] || '', totalPoin: 20 + (i * 7) % 19 })) }),
  saveKeaktifan: p => { if (p.jenis) mockDb.aktif[p.idSiswa] = p.jenis; else delete mockDb.aktif[p.idSiswa]; return { totalPoin: null }; },
  getNilai: () => ({ siswa: mockDb.siswa.map((s, i) => ({ id: s.id, nama: s.nama, tugas: mockDb.nilai[i][0], uts: mockDb.nilai[i][1], uas: i === 11 ? null : mockDb.nilai[i][2] })) }),
  saveNilai: p => { p.items.forEach(it => { const i = mockDb.siswa.findIndex(x => x.id === it.idSiswa); if (i > -1) mockDb.nilai[i] = [it.tugas, it.uts, it.uas]; }); return { jumlah: p.items.length }; },
  getPengaturan: () => { const d = JSON.parse(JSON.stringify(mockDb.setting)); Object.assign(d.global, { semesterNama: 'Semester Genap 2025/2026', semesterMulai: '2026-01-05', namaGuru: 'Ibu Ratna Sari', sapaan: 'Bu Ratna', peran: 'Guru Matematika', namaSekolah: 'UPT SMP Negeri 4 Gresik' }, mockDb.setting.global); return d; },
  savePengaturan: p => { Object.assign(mockDb.setting.global, p.global); mockDb.setting.perKelas = mockDb.setting.perKelas.map(x => Object.assign({}, x, (p.perKelas || []).find(y => y.idKelas === x.idKelas) || {})); return { tersimpan: true }; },
  saveAgenda: p => { const id = p.id || 'a' + Date.now(), a = mockDb.setting.agenda, i = a.findIndex(x => x.id === id); const row = { id, judul: p.judul, keterangan: p.keterangan, tanggal: p.tanggal }; if (i > -1) a[i] = row; else a.push(row); return { id }; },
  deleteAgenda: p => { mockDb.setting.agenda = mockDb.setting.agenda.filter(x => x.id !== p.id); return { id: p.id }; },
  getRekap: () => mockRekap(),
  exportRekap: p => ({ namaBerkas: 'Rekap Kelas 8A Matematika (demo).csv', mimeType: 'text/csv', base64: btoa('No;Nama;Nilai Akhir\n' + mockRekap().siswa.map((x, i) => (i + 1) + ';' + x.nama + ';' + x.nilaiAkhir).join('\n')), jumlahBaris: 12 })
};
const MOCK_EMPTY = {
  getDashboardData: () => ({ stats: { jumlahSiswa: 0, jumlahKelas: 0, kehadiranHariIni: null, rataNilaiAkhir: null }, trenKehadiran: { labels: [], values: [] }, ketuntasan: { tuntas: 0, katrol: 0, belum: 0 }, agenda: [], perhatian: [] }),
  getKelasMapel: () => ({ kelas: [], mapel: [] }),
  getSiswaKelas: () => [],
  getAbsensi: () => ({ tersimpan: false, siswa: [] }),
  getKeaktifan: () => ({ poinBenar: 2, poinSalah: 1, siswa: [] }),
  getNilai: () => ({ siswa: [] }),
  getPengaturan: () => ({ global: mockDb.setting.global, perKelas: [], agenda: [] }),
  getRekap: () => ({ kkm: 75, totalPertemuan: 0, siswa: [], trenKeaktifan: { labels: [], values: [] }, perubahanKeaktifan: null })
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
const BOTTOM_NAV = ['dashboard', 'absensi', 'keaktifan', 'nilai', 'rekap'];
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
// BAGIAN 3: SIDEBAR MOBILE (geser dari kiri)
// ════════════════════════════════════════════════════════
function toggleSidebar() {
  const sb = document.getElementById('sidebar');
  let overlay = document.querySelector('.sidebar-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.className = 'sidebar-overlay';
    overlay.addEventListener('click', closeSidebar);
    document.body.appendChild(overlay);
  }
  const open = !sb.classList.contains('show');
  sb.classList.toggle('show', open);
  overlay.classList.toggle('show', open);
  document.querySelectorAll('[data-action="toggle-sidebar"]').forEach(b => b.setAttribute('aria-expanded', open));
  if (open) { const first = sb.querySelector('.nav-link'); if (first) first.focus(); }
}
function closeSidebar() {
  document.getElementById('sidebar').classList.remove('show');
  const overlay = document.querySelector('.sidebar-overlay');
  if (overlay) overlay.classList.remove('show');
  document.querySelectorAll('[data-action="toggle-sidebar"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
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
function openFormModal({ title, bodyHtml, saveLabel = 'Simpan', onSubmit }) {
  const el = document.getElementById('formModal');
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
  return ensurePilihan().then(() => {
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
    fail: ['fail', 'bi-exclamation-circle', 'Gagal menyimpan.'], dirty: ['dirty', 'bi-pencil', 'Belum disimpan'], none: null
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
  if (!st.jumlahKelas) {
    clearEls('dashTrend', 'dashTuntas', 'dashAgenda', 'dashPerhatian');
    el('dashHeroBody').innerHTML = `<h2 class="hero-title">Mulai dengan menambahkan kelas</h2>
      <p class="mb-0 mt-1 small" style="opacity:.9">Setelah kelas dan siswa ada, absensi, keaktifan, dan nilai bisa diisi dari sini.</p>
      <div class="hero-actions"><a class="btn btn-white" href="#/kelasMapel" data-section="kelasMapel"><i class="bi bi-plus-lg" aria-hidden="true"></i> Tambah kelas</a></div>`;
    showNoKelas('dashStats');
    state.agenda = (data && data.agenda) || []; renderNotif();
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
      <div class="stat-foot">${ph.length ? 'alpa berulang atau di bawah KKM' : 'Tidak ada siswa yang perlu dipantau'}</div>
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
      <div class="donut"><canvas id="dashDonut" role="img" aria-label="Tuntas ${pct(kt.tuntas)}, katrol ${pct(kt.katrol)}, belum dinilai ${pct(kt.belum)}"></canvas>
        <div class="donut-center"><b>${formatAngka(total)}</b><small>Siswa</small></div></div>
      <ul class="donut-legend">
        <li style="--sw: var(--chart-2)"><span class="sw"></span><span class="lbl">Tuntas</span><span class="val">${pct(kt.tuntas)}</span></li>
        <li style="--sw: var(--chart-3)"><span class="sw"></span><span class="lbl">Katrol</span><span class="val">${pct(kt.katrol)}</span></li>
        <li style="--sw: var(--chart-4)"><span class="sw"></span><span class="lbl">Belum dinilai</span><span class="val">${pct(kt.belum)}</span></li>
      </ul></div>`;
    renderChart('dashDonut', () => donutConfig(['Tuntas', 'Katrol', 'Belum dinilai'], [kt.tuntas, kt.katrol, kt.belum], ['--chart-2', '--chart-3', '--chart-4']));
  } else showState('dashTuntas', 'empty', { icon: 'bi-pie-chart', title: 'Belum ada nilai akhir', text: 'Distribusi muncul setelah nilai tugas, UTS, dan UAS diisi.', actionLabel: 'Isi nilai', actionIcon: 'bi-journal-check', onAction: () => navigateTo('nilai') });

  // Agenda (linimasa: titik pertama bercahaya)
  state.agenda = data.agenda || [];
  renderNotif();
  const ag = el('dashAgenda'); ag.removeAttribute('aria-busy');
  const upcoming = state.agenda.filter(a => a.tanggal >= isoToday()).sort((a, b) => a.tanggal.localeCompare(b.tanggal)).slice(0, 4);
  if (upcoming.length) {
    ag.innerHTML = `<ul class="timeline">${upcoming.map((a, i) => `
      <li class="${i === 0 ? 'now' : ''}"><div class="time">${a.tanggal === isoToday() ? 'Hari ini' : formatTglPanjang(a.tanggal)}</div>
        <div class="what">${escapeHtml(a.judul)}</div>${a.keterangan ? `<div class="desc">${escapeHtml(a.keterangan)}</div>` : ''}</li>`).join('')}</ul>`;
  } else showState('dashAgenda', 'empty', { icon: 'bi-calendar', title: 'Belum ada agenda', text: 'Catat jadwal UTS, UAS, atau batas input nilai agar tidak terlewat.', actionLabel: 'Tambah agenda', onAction: () => openAgendaFromAnywhere() });

  // Perhatian
  const pBox = el('dashPerhatian'); pBox.removeAttribute('aria-busy');
  const cnt = el('dashPerhatianCount'); cnt.textContent = ph.length ? ph.length + ' siswa' : ''; cnt.hidden = !ph.length;
  if (ph.length) {
    pBox.innerHTML = `<ul class="list-rows rows-pad">${ph.map(p => `
      <li><span class="initials ${p.jenis === 'alpa' ? 't-a' : 't-s'}" aria-hidden="true">${escapeHtml(inisial(p.nama))}</span>
        <div class="lr-main"><b>${escapeHtml(p.nama)}</b><small>${escapeHtml(p.kelas)}</small></div>
        <span class="badge-st ${p.jenis === 'alpa' ? 'a' : 's'}"><i class="bi ${p.jenis === 'alpa' ? 'bi-x-circle' : 'bi-exclamation-circle'}" aria-hidden="true"></i>${escapeHtml(p.alasan)}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-action="lihat-siswa" data-nama="${escapeHtml(p.nama)}" aria-label="Lihat rekap ${escapeHtml(p.nama)}">Lihat</button></li>`).join('')}</ul>`;
  } else showState('dashPerhatian', 'done', { icon: 'bi-emoji-smile', title: 'Semua siswa aman', text: 'Tidak ada siswa dengan alpa berulang atau nilai di bawah KKM.' });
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
    el('kelasDetail').closest('.col-xl-5').hidden = true;
    clearEls('kelasDetail');
    return showState('tableKelas', 'empty', { icon: 'bi-mortarboard', title: 'Belum ada kelas', text: 'Tambahkan kelas satu per satu, atau impor kelas dan siswa sekaligus dari Excel.', actionLabel: 'Tambah kelas', onAction: openKelasForm });
  }
  el('kelasDetail').closest('.col-xl-5').hidden = false;
  const per = 10, pages = Math.max(1, Math.ceil(rows.length / per));
  state.kelasPage = Math.min(state.kelasPage, pages);
  const start = (state.kelasPage - 1) * per, view = rows.slice(start, start + per);
  if (!state.selectedKelas || !rows.some(k => k.id === state.selectedKelas)) state.selectedKelas = rows[0].id;
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
    <thead><tr><th class="th-upper">Nama kelas</th><th class="th-upper">Mata pelajaran</th><th class="th-upper num">Jumlah siswa</th><th class="th-upper text-end">Aksi</th></tr></thead>
    <tbody>${view.map(k => `<tr class="row-click ${k.id === state.selectedKelas ? 'is-selected' : ''}" data-action="pilih-kelas" data-id="${escapeHtml(k.id)}" tabindex="0" aria-selected="${k.id === state.selectedKelas}">
      <td data-label="Kelas" class="cell-title"><span class="cell-main">${escapeHtml(k.nama)}</span></td>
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
      <p class="panel-sub">${escapeHtml(k.namaMapel || '')} • ${formatAngka(state.siswaKelas.length)} siswa</p></div>
      <button type="button" class="btn btn-secondary btn-sm" data-action="add-siswa"><i class="bi bi-person-plus" aria-hidden="true"></i> Tambah siswa</button></div>`;
  const importBtn = `<button type="button" class="btn btn-primary w-100" data-action="impor-siswa"><i class="bi bi-file-earmark-arrow-up" aria-hidden="true"></i> Impor siswa dari Excel</button>`;
  if (!state.siswaKelas.length) {
    box.innerHTML = head + `<div id="kelasDetailEmpty" class="my-3"></div>` + importBtn;
    return showState('kelasDetailEmpty', 'empty', { icon: 'bi-people', title: 'Belum ada siswa', text: 'Impor daftar siswa dari Excel atau tambahkan satu per satu.' });
  }
  box.innerHTML = head + `<div class="mini-table"><div class="mini-scroll"><table class="table mb-0">
    <thead><tr><th class="th-upper">No</th><th class="th-upper">Nama</th><th aria-label="Aksi"></th></tr></thead>
    <tbody>${state.siswaKelas.map((s, i) => `<tr><td class="no-col">${String(i + 1).padStart(2, '0')}</td>
      <td><span class="cell-main fw-normal">${escapeHtml(s.nama)}</span>${s.nisn ? `<span class="cell-sub">NISN ${escapeHtml(s.nisn)}</span>` : ''}</td>
      <td class="text-end"><div class="row-actions">
        <button type="button" class="btn-icon" data-action="edit-siswa" data-id="${escapeHtml(s.id)}" aria-label="Ubah ${escapeHtml(s.nama)}"><i class="bi bi-pencil" aria-hidden="true"></i></button>
        <button type="button" class="btn-icon danger" data-action="delete-siswa" data-id="${escapeHtml(s.id)}" aria-label="Hapus ${escapeHtml(s.nama)}"><i class="bi bi-trash" aria-hidden="true"></i></button></div></td></tr>`).join('')}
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
  const ok = await confirmDialog({ title: `Hapus ${s.nama}?`, message: 'Riwayat absensi, keaktifan, dan nilai siswa ini ikut terhapus dan tidak bisa dikembalikan.', confirmLabel: 'Hapus siswa' });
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
    return callApi('getAbsensi', absKey()).then(renderAbsensi);
  }).then(() => { if (el('tableAbsensi').querySelector('.state-box')) el('absSummary').innerHTML = ''; });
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
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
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
  return callApi('saveAbsensi', payload).then(() => { state.absensi.saved = true; state.absensi.menyimpan = false; setSaveChip('absSave', 'ok'); Data.isi('getAbsensi', kunci, { tersimpan: true, siswa: daftar }); })
    .catch(e => { state.absensi.menyimpan = false; setSaveChip('absSave', 'fail', saveAbsensiNow); if (e.code === 'FORBIDDEN') showToast('Tidak punya akses', e.message, 'warning'); });
}
function updateBulk() {
  const n = state.absensi.selected.size;
  el('bulkCount').textContent = n + ' dipilih';
  el('bulkBar').classList.toggle('show', n > 0);
  const all = el('absAll');
  if (all) { all.checked = n && n === state.absensi.siswa.length; all.indeterminate = n > 0 && n < state.absensi.siswa.length; }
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
    return callApi('getKeaktifan', aktKey()).then(renderKeaktifan);
  });
}
const aktKey = () => ({ idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, tanggal: el('aktTanggal').value || isoToday() });
const poinOf = jenis => jenis === 'Benar' ? state.keaktifan.poinBenar : jenis === 'Salah' ? state.keaktifan.poinSalah : 0;

function renderKeaktifan(data) {
  const box = el('tableKeaktifan'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  state.keaktifan.poinBenar = Number(data.poinBenar ?? 2);
  state.keaktifan.poinSalah = Number(data.poinSalah ?? 1);
  state.keaktifan.siswa = (data.siswa || []).map(s => ({ ...s, jenis: s.jenis || '' }));
  const pb = state.keaktifan.poinBenar, ps = state.keaktifan.poinSalah;
  el('aktInfo').innerHTML = `Poin Benar +${pb} dan Salah +${ps} dapat diubah di <a href="#" data-section="pengaturan">Pengaturan</a>. Total poin dihitung sejak awal semester.`;
  if (!state.keaktifan.siswa.length) {
    return showState('tableKeaktifan', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini', text: 'Impor daftar siswa dari Excel di menu Kelas & Mapel.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  }
  setSaveChip('aktSave', 'ok');
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
    <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="text-center">Benar +${pb}</th><th class="text-center">Salah +${ps}</th><th class="num">Total Poin</th></tr></thead>
    <tbody>${state.keaktifan.siswa.map((s, i) => `<tr data-id="${escapeHtml(s.id)}">
      <td class="no-col">${i + 1}</td>
      <td class="cell-title" data-label="Nama"><span class="cell-main fw-normal">${escapeHtml(s.nama)}</span></td>
      <td class="td-tog text-center" data-label="" colspan="1"><div class="tog-pair d-md-none">${togButtons(s)}</div><span class="d-none d-md-inline">${togButton(s, 'Benar')}</span></td>
      <td class="text-center d-none d-md-table-cell">${togButton(s, 'Salah')}</td>
      <td class="num fw-bold" data-label="Total poin" data-total="${escapeHtml(s.id)}">${formatAngka(s.totalPoin)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}
const togButton = (s, jenis) => `<button type="button" class="tog ${jenis.toLowerCase()}" data-action="set-aktif" data-id="${escapeHtml(s.id)}" data-jenis="${jenis}" aria-pressed="${s.jenis === jenis}" aria-label="${jenis} untuk ${escapeHtml(s.nama)}, plus ${poinOf(jenis)} poin"><i class="bi ${jenis === 'Benar' ? 'bi-check-lg' : 'bi-x-lg'}" aria-hidden="true"></i> ${jenis} +${poinOf(jenis)}</button>`;
const togButtons = s => togButton(s, 'Benar') + togButton(s, 'Salah');

function setAktif(id, jenis) {
  const s = state.keaktifan.siswa.find(x => x.id === id); if (!s) return;
  const prev = { jenis: s.jenis, total: s.totalPoin };
  const next = s.jenis === jenis ? '' : jenis;               // ketuk lagi = batalkan
  s.totalPoin = Number(s.totalPoin || 0) - poinOf(s.jenis) + poinOf(next);
  s.jenis = next;
  paintAktifRow(s);
  const kunci = aktKey(), simpanCache = () => Data.isi('getKeaktifan', kunci, { poinBenar: state.keaktifan.poinBenar, poinSalah: state.keaktifan.poinSalah, siswa: state.keaktifan.siswa.map(x => ({ id: x.id, nama: x.nama, jenis: x.jenis, totalPoin: x.totalPoin })) });
  simpanCache();
  state.keaktifan.menyimpan = (state.keaktifan.menyimpan || 0) + 1;
  setSaveChip('aktSave', 'busy');
  callApi('saveKeaktifan', { ...aktKey(), idSiswa: id, jenis: next })
    .then(r => { state.keaktifan.menyimpan--; if (r && r.totalPoin != null) { s.totalPoin = r.totalPoin; paintAktifRow(s); } if (!state.keaktifan.menyimpan) setSaveChip('aktSave', 'ok'); simpanCache(); })
    .catch(e => {
      state.keaktifan.menyimpan--;
      s.jenis = prev.jenis; s.totalPoin = prev.total; paintAktifRow(s); simpanCache();
      setSaveChip('aktSave', 'fail', () => setAktif(id, jenis));
      showToast(e.code === 'FORBIDDEN' ? 'Tidak punya akses' : 'Poin belum tersimpan', e.message, e.code === 'FORBIDDEN' ? 'warning' : 'danger');
    });
}
function paintAktifRow(s) {
  document.querySelectorAll(`#tableKeaktifan [data-action="set-aktif"][data-id="${CSS.escape(s.id)}"]`).forEach(b => b.setAttribute('aria-pressed', b.dataset.jenis === s.jenis));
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
    return callApi('getNilai', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }).then(renderNilai);
  });
}

const FIELDS_NILAI = [['tugas', 'Tugas'], ['uts', 'UTS'], ['uas', 'UAS']];
function renderNilai(data) {
  const box = el('tableNilai'); box.dataset.loaded = '1'; box.removeAttribute('aria-busy');
  state.nilai.siswa = (data.siswa || []).map(s => ({ ...s }));
  state.nilai.original = JSON.stringify(state.nilai.siswa);
  state.nilai.dirty = false;
  if (!state.nilai.siswa.length) {
    el('nilActions').hidden = true;
    return showState('tableNilai', 'empty', { icon: 'bi-people', title: 'Belum ada siswa di kelas ini', text: 'Impor daftar siswa dari Excel di menu Kelas & Mapel.', actionLabel: 'Buka Kelas & Mapel', actionIcon: 'bi-mortarboard', onAction: () => navigateTo('kelasMapel') });
  }
  el('nilActions').hidden = false;
  setSaveChip('nilSave', 'ok');
  box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table">
    <thead><tr><th class="no-col">No</th><th>Nama Siswa</th>${FIELDS_NILAI.map(f => `<th class="text-center">${f[1]}</th>`).join('')}</tr></thead>
    <tbody>${state.nilai.siswa.map((s, i) => `<tr data-id="${escapeHtml(s.id)}"><td class="no-col">${i + 1}</td>
      <td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}</span></td>
      ${FIELDS_NILAI.map(f => `<td data-label="${f[1]}"><div><input class="form-control score-input" id="n-${escapeHtml(s.id)}-${f[0]}" data-nilai="${f[0]}" data-id="${escapeHtml(s.id)}"
        inputmode="decimal" autocomplete="off" value="${s[f[0]] == null ? '' : escapeHtml(String(s[f[0]]).replace('.', ','))}" aria-label="${f[1]} ${escapeHtml(s.nama)}"></div></td>`).join('')}</tr>`).join('')}
    </tbody></table></div></div>`;
}
/** Kembalikan pesan galat atau '' jika valid. Kosong boleh (belum dinilai). */
function cekNilai(v) {
  if (v === '') return '';
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? '' : 'Nilai harus 0–100';
}
async function submitNilai() {
  const inputs = [...document.querySelectorAll('#tableNilai [data-nilai]')];
  let firstBad = null;
  inputs.forEach(inp => { if (!setFieldError(inp, cekNilai(inp.value.trim())) && !firstBad) firstBad = inp; });
  if (firstBad) { firstBad.focus(); return showToast('Ada nilai yang belum benar', 'Perbaiki kolom bertanda merah, lalu simpan lagi.', 'warning'); }
  const btn = el('btnSimpanNilai');
  setBusy(btn, true); setSaveChip('nilSave', 'busy');
  const items = state.nilai.siswa.map(s => ({ idSiswa: s.id, tugas: s.tugas, uts: s.uts, uas: s.uas }));
  try {
    await callApi('saveNilai', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel, items });
    state.nilai.original = JSON.stringify(state.nilai.siswa); state.nilai.dirty = false;
    Data.isi('getNilai', { idKelas: state.pick.idKelas, idMapel: state.pick.idMapel }, { siswa: JSON.parse(state.nilai.original) });
    setSaveChip('nilSave', 'ok'); showToast('Nilai disimpan', `${items.length} siswa · nilai akhir dihitung ulang`, 'success');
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
    <div class="set-section"><h3>Penilaian</h3><p class="panel-sub">Atur standar ketuntasan minimal dan rentang nilai katrol.</p>
      <div class="row g-3">${num('gKkm', 'KKM', g.kkm)}${num('gBawah', 'Batas bawah', g.batasBawah)}${num('gAtas', 'Batas atas', g.batasAtas)}</div></div>
    <div class="set-section"><h3>Poin Keaktifan</h3><p class="panel-sub">Poin yang diberikan saat mencatat partisipasi siswa di kelas.</p>
      <div class="row g-3">${num('gBenar', 'Poin benar', g.poinBenar)}${num('gSalah', 'Poin salah', g.poinSalah)}</div></div>
    <div class="set-section"><h3>Bobot Penilaian</h3><p class="panel-sub">Persentase kontribusi tiap komponen terhadap nilai asli.</p>
      <div class="row g-3">${pct('bTugas', 'Tugas', g.bobot.tugas)}${pct('bUts', 'UTS', g.bobot.uts)}${pct('bUas', 'UAS', g.bobot.uas)}${pct('bAktif', 'Keaktifan', g.bobot.keaktifan)}${pct('bAbsen', 'Absensi', g.bobot.absensi)}</div>
      <div class="total-bar" id="bobotTotal" aria-live="polite"></div></div>
    <div class="set-section"><div class="d-flex flex-wrap justify-content-between align-items-start gap-2"><div><h3>Rumus Katrol Kustom</h3><p class="panel-sub">Opsional. Kosongkan untuk memakai rumus bawaan.</p></div>
      <a href="#" class="text-link" data-action="rumus-bawaan">Gunakan rumus bawaan</a></div>
      <label class="form-label" for="gRumus">Rumus katrol kustom</label>
      <textarea class="form-control formula" id="gRumus" rows="3" placeholder="batas_bawah + (nilai_asli / kkm) * (kkm - 1 - batas_bawah)" data-help="gRumusHelp">${escapeHtml(g.rumusKatrol || '')}</textarea>
      <div class="form-text" id="gRumusHelp">Variabel: <code>nilai_asli</code>, <code>kkm</code>, <code>batas_bawah</code>, <code>batas_atas</code>. Hanya dipakai untuk siswa dengan nilai asli di bawah KKM. Hasil dibulatkan dan tidak boleh mencapai KKM.</div></div>
  </div></div>
  <div data-tabpane="set-kelas" hidden>${(data.perKelas || []).length ? data.perKelas.map(pk => classSetHtml(pk, g)).join('') : '<div id="setKelasEmpty"></div>'}</div>
  <div data-tabpane="set-agenda" hidden><div id="agendaList"></div></div>
  <div data-tabpane="set-keamanan" hidden><div id="keamananBody"></div></div>
  <div data-tabpane="set-migrasi" hidden><div id="migrasiBody"></div></div>
  <div class="sticky-actions" id="setActions">
    <button type="button" class="btn btn-secondary" data-action="set-batal">Batal</button>
    <button type="button" class="btn btn-primary" data-action="set-simpan" id="btnSimpanSet">Simpan pengaturan</button></div>`;
  if (!(data.perKelas || []).length) showState('setKelasEmpty', 'empty', { icon: 'bi-mortarboard', title: 'Belum ada kelas', text: 'Pengaturan khusus per kelas muncul setelah kelas ditambahkan.' });
  updateBobotTotal();
  renderAgendaList(); renderKeamanan(); renderMigrasi();
  setTab('set', state.setTab);
}
function classSetHtml(pk, g) {
  const v = k => pk.nilai && pk.nilai[k] != null ? pk.nilai[k] : '';
  const b = k => pk.nilai && pk.nilai.bobot && pk.nilai.bobot[k] != null ? pk.nilai.bobot[k] : '';
  const f = (key, label, val, ph) => `<div class="col-6 col-md-4 col-xl-2"><label class="form-label" for="pk-${pk.idKelas}-${key}">${label}</label><input class="form-control" id="pk-${pk.idKelas}-${key}" data-pk="${pk.idKelas}" data-key="${key}" inputmode="numeric" value="${val}" placeholder="${ph}"></div>`;
  return `<div class="class-set" data-kelas="${escapeHtml(pk.idKelas)}">
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-3">
      <b>${escapeHtml(pk.namaKelas)}</b>
      <div class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" role="switch" id="pkg-${escapeHtml(pk.idKelas)}" data-pk-global="${escapeHtml(pk.idKelas)}" ${pk.pakaiGlobal ? 'checked' : ''}>
        <label class="form-check-label" for="pkg-${escapeHtml(pk.idKelas)}">Pakai pengaturan global</label></div></div>
    <div class="row g-3 mt-1" ${pk.pakaiGlobal ? 'hidden' : ''} data-pk-fields="${escapeHtml(pk.idKelas)}">
      ${f('kkm', 'KKM', v('kkm'), g.kkm)}${f('batasBawah', 'Batas bawah', v('batasBawah'), g.batasBawah)}${f('batasAtas', 'Batas atas', v('batasAtas'), g.batasAtas)}
      ${f('poinBenar', 'Poin benar', v('poinBenar'), g.poinBenar)}${f('poinSalah', 'Poin salah', v('poinSalah'), g.poinSalah)}
      <div class="col-12 form-text mt-1">Kolom kosong memakai nilai global (angka abu-abu). Bobot penilaian mengikuti pengaturan global.</div>
    </div></div>`;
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
  const global = { kkm: n('gKkm'), batasBawah: n('gBawah'), batasAtas: n('gAtas'), poinBenar: n('gBenar'), poinSalah: n('gSalah'),
    bobot: { tugas: n('bTugas'), uts: n('bUts'), uas: n('bUas'), keaktifan: n('bAktif'), absensi: n('bAbsen') }, rumusKatrol: el('gRumus').value.trim(),
    namaGuru: el('gNamaGuru').value.trim(), sapaan: el('gSapaan').value.trim(), peran: el('gPeran').value.trim(), namaSekolah: el('gSekolah').value.trim(),
    semesterNama: el('gSemNama').value.trim(), semesterMulai: el('gSemMulai').value };
  const perKelas = [...document.querySelectorAll('.class-set')].map(c => {
    const id = c.dataset.kelas, nilai = {};
    c.querySelectorAll('[data-pk]').forEach(i => { if (i.value.trim() !== '') nilai[i.dataset.key] = Number(i.value); });
    return { idKelas: id, pakaiGlobal: c.querySelector('[data-pk-global]').checked, nilai };
  });
  return { global, perKelas };
}
function validateSettings() {
  const chk = (id, test, msg) => setFieldError(el(id), test ? '' : msg);
  const v = id => Number(el(id).value), filled = id => el(id).value.trim() !== '' && Number.isFinite(Number(el(id).value));
  let ok = true;
  ok &= chk('gKkm', filled('gKkm') && v('gKkm') > 0 && v('gKkm') <= 100, 'KKM harus 1–100.');
  ok &= chk('gBawah', filled('gBawah') && v('gBawah') >= 0 && v('gBawah') < v('gKkm'), 'Batas bawah harus di bawah KKM.');
  ok &= chk('gAtas', filled('gAtas') && v('gAtas') >= v('gKkm') && v('gAtas') <= 100, 'Batas atas harus antara KKM dan 100.');
  ok &= chk('gBenar', filled('gBenar') && v('gBenar') >= 0, 'Poin benar minimal 0.');
  ok &= chk('gSalah', filled('gSalah') && v('gSalah') >= 0, 'Poin salah minimal 0.');
  document.querySelectorAll('[data-pk]').forEach(i => { ok &= setFieldError(i, i.value.trim() === '' || (Number(i.value) >= 0 && Number(i.value) <= 100) ? '' : 'Isi 0–100.'); });
  if (updateBobotTotal() !== 100) { ok = false; showToast('Bobot belum 100%', 'Sesuaikan bobot tugas, UTS, UAS, keaktifan, dan absensi.', 'warning'); }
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
  el('rekapCharts').innerHTML = `<div class="bento">
    <div class="tile lg-8"><div class="panel-head"><div><h2 class="section-title">Nilai Akhir per Siswa</h2><p class="panel-sub">Biru tuntas, merah hasil katrol</p></div><span class="kkm-pill">KKM ${d.kkm}</span></div>
      <div class="chart-box"><canvas id="rekBar" role="img" aria-label="Nilai akhir per siswa. ${d.siswa.filter(s => s.tuntas).length} tuntas, ${d.siswa.filter(s => !s.tuntas).length} hasil katrol."></canvas></div></div>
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
      { label: 'Nilai akhir', data: d.siswa.map(s => s.nilaiAkhir), backgroundColor: d.siswa.map(s => s.tuntas ? getCssVar('--accent') : getCssVar('--danger')), borderRadius: 4, maxBarThickness: 24, order: 1 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: t => t.dataset.label === 'KKM' ? ` KKM ${kkm}` : ` ${d.siswa[t.dataIndex].nama}: ${t.parsed.y} (${d.siswa[t.dataIndex].tuntas ? 'tuntas' : 'katrol'})` } } },
      scales: { y: { min: 0, max: 100, ticks: { stepSize: 25 }, grid: { color: getCssVar('--border-color') } }, x: { grid: { display: false }, ticks: { font: { size: 11 } } } } }
  }));
  renderChart('rekPie', () => donutConfig(['Hadir', 'Sakit', 'Izin', 'Alpa'], [tot.H, tot.S, tot.I, tot.A], ['--chart-h', '--chart-s', '--chart-i', '--chart-a']));
  const tr = d.trenKeaktifan || {};
  if (tr.values && tr.values.length) renderChart('rekLine', () => lineConfig(tr.labels, tr.values, { label: 'Skor keaktifan', min: 0, max: 100 }));
  else showState('rekLineBox', 'empty', { icon: 'bi-graph-up', title: 'Belum ada data keaktifan', text: 'Catat Benar/Salah di Keaktifan Harian.' });
}

function rekapRows() {
  const q = el('rekCari').value.trim().toLowerCase();
  return (state.rekap.data ? state.rekap.data.siswa : []).filter(s => !q || s.nama.toLowerCase().includes(q));
}
function renderRekapTable() {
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
  } else {
    const dash = v => v == null ? '<span class="text-muted">–</span>' : formatDesimal(v);
    box.innerHTML = `<div class="table-card"><div class="table-responsive"><table class="table table-hover">
      <thead><tr><th class="no-col">No</th><th>Nama Siswa</th><th class="num">Benar</th><th class="num">Salah</th><th class="num">Total Poin</th><th class="num">Skor Keaktifan</th><th class="num">Nilai Asli</th><th class="num">Nilai Katrol</th><th class="text-center">Nilai Akhir</th></tr></thead>
      <tbody>${rows.map((s, i) => `<tr><td class="no-col">${i + 1}</td><td class="cell-title" data-label="Nama"><span class="cell-main">${escapeHtml(s.nama)}</span></td>
        <td class="num" data-label="Benar">${formatAngka(s.benar)}</td><td class="num" data-label="Salah">${formatAngka(s.salah)}</td>
        <td class="num" data-label="Total poin">${formatAngka(s.totalPoin)}</td><td class="num" data-label="Skor keaktifan">${dash(s.skorKeaktifan)}</td>
        <td class="num" data-label="Nilai asli">${dash(s.nilaiAsli)}</td><td class="num" data-label="Nilai katrol">${dash(s.nilaiKatrol)}</td>
        <td class="text-center" data-label="Nilai akhir">${s.nilaiAkhir == null ? '<span class="badge-st neutral">Belum dinilai</span>' : `<span class="grade-pill ${s.tuntas ? 'tuntas' : 'katrol'}" title="${s.tuntas ? 'Tuntas' : 'Hasil katrol'}"><i class="bi ${s.tuntas ? 'bi-check-lg' : 'bi-arrow-up-short'}" aria-hidden="true"></i>${formatDesimal(s.nilaiAkhir)}<span class="visually-hidden">, ${s.tuntas ? 'tuntas' : 'hasil katrol'}</span></span>`}</td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="grade-legend"><span><span class="grade-pill tuntas"><i class="bi bi-check-lg" aria-hidden="true"></i>Tuntas</span> nilai asli ≥ KKM ${kkm}</span><span><span class="grade-pill katrol"><i class="bi bi-arrow-up-short" aria-hidden="true"></i>Katrol</span> nilai asli di bawah KKM, dinaikkan sesuai rumus</span></div>`;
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
  if (group === 'rek') { state.rekap.tab = pane; if (state.rekap.data) renderRekapTable(); }
}

// ════════════════════════════════════════════════════════
// BAGIAN 7: EVENT GLOBAL
// ════════════════════════════════════════════════════════
const findBy = (list, id) => (list || []).find(r => String(r.id) === String(id));
const ACTIONS = {
  'toggle-sidebar': toggleSidebar,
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
  'pilih-kelas': (b, e) => { if (e.target.closest('.row-actions')) return; state.selectedKelas = b.dataset.id; renderKelasTable(); },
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
  // Nilai
  'nilai-batal': () => { if (!state.nilai.dirty) return; renderNilai({ siswa: JSON.parse(state.nilai.original) }); showToast('Perubahan dibatalkan', 'Nilai kembali seperti terakhir disimpan.', 'info'); },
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
  if (t.id === 'absAll') { document.querySelectorAll('[data-absel]').forEach(c => { c.checked = t.checked; t.checked ? state.absensi.selected.add(c.dataset.absel) : state.absensi.selected.delete(c.dataset.absel); }); updateBulk(); }
  if (t.dataset.pkGlobal) { document.querySelector(`[data-pk-fields="${CSS.escape(t.dataset.pkGlobal)}"]`).hidden = t.checked; }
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
  if (t.hasAttribute && t.hasAttribute('data-bobot')) updateBobotTotal();
});
document.addEventListener('focusout', e => { if (e.target.dataset && e.target.dataset.nilai) setFieldError(e.target, cekNilai(e.target.value.trim())); });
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
  Data.prefetch([['getKelasMapel', {}], ['getPengaturan', {}]]);     // menu yang hampir pasti dibuka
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
function muatHalaman(id) {
  const p = state.pick;
  switch (id) {
    case 'dashboard': return [['getDashboardData', {}]];
    case 'kelasMapel': return [['getKelasMapel', {}]];
    case 'pengaturan': return [['getPengaturan', {}]];
    case 'absensi': return p.idKelas ? [['getAbsensi', { idKelas: p.idKelas, idMapel: p.idMapel, tanggal: el('absTanggal').value || isoToday() }]] : [['getKelasMapel', {}]];
    case 'keaktifan': return p.idKelas ? [['getKeaktifan', { idKelas: p.idKelas, idMapel: p.idMapel, tanggal: el('aktTanggal').value || isoToday() }]] : [['getKelasMapel', {}]];
    case 'nilai': return p.idKelas ? [['getNilai', { idKelas: p.idKelas, idMapel: p.idMapel }]] : [['getKelasMapel', {}]];
    case 'rekap': return p.idKelas ? [['getRekap', rekapParams()]] : [['getKelasMapel', {}]];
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
  wadah.classList.add('has-ind');
}
function updateIndicators() {
  const sb = document.querySelector('.sidebar-nav');
  if (sb) {
    const a = sb.querySelector('.nav-link.active'), ind = indikator(sb, 'nav-indicator');
    if (a && a.parentElement.offsetParent) letakkan(ind, sb, { transform: `translateY(${a.parentElement.offsetTop}px)` });
    else sb.classList.remove('has-ind');
  }
  const bn = document.querySelector('.bottom-nav');
  if (bn) {
    const a = bn.querySelector('a.active, button.active'), ind = indikator(bn, 'nav-indicator');
    if (a && getComputedStyle(bn).display !== 'none') letakkan(ind, bn, { width: a.offsetWidth + 'px', transform: `translateX(${a.offsetLeft}px)` });
    else bn.classList.remove('has-ind');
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
  const cek = () => tb.classList.toggle('is-scrolled', scrollY > 4);
  addEventListener('scroll', cek, { passive: true }); cek();
}
function initGerak() {
  initRipple(); initSpotlight(); initScrollShadow();
  const mo = new MutationObserver(aturIndikator);
  document.querySelectorAll('.sidebar-nav, .bottom-nav, .tabs-line').forEach(w => mo.observe(w, { attributes: true, subtree: true, attributeFilter: ['class', 'aria-selected', 'hidden'] }));
  addEventListener('resize', debounce(updateIndicators, 120));
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateIndicators);
  updateIndicators();
}
document.addEventListener('DOMContentLoaded', initGerak);
