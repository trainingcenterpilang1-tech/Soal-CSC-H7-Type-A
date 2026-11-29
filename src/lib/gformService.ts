import { ExamResult } from '../types';
import {
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_TABLE_DATA_PESERTA,
} from '../data/defaultData';
import { triggerAppSync } from './sheetsService';

export const DEFAULT_GFORM_VIEW_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSfzDkuspFeo7AeQmTmrQbhk3Mpd6mP0Wtg3m119qL8z72QT9A/viewform';

export const DEFAULT_GFORM_RESPONSE_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSfzDkuspFeo7AeQmTmrQbhk3Mpd6mP0Wtg3m119qL8z72QT9A/formResponse';

const GFORM_STORAGE_KEY = 'stm_custom_gform_url';
const SUPABASE_GFORM_KEY = '__CONFIG_GFORM__';

export function isValidGFormUrl(url: string): boolean {
  const clean = url.trim();
  return Boolean(
    clean &&
      clean.startsWith('http') &&
      (clean.includes('docs.google.com/forms') || clean.includes('forms.gle/'))
  );
}

export function normalizeGFormViewUrl(url: string): string {
  const clean = url.trim();
  if (!clean) return DEFAULT_GFORM_VIEW_URL;

  if (clean.includes('docs.google.com/forms')) {
    // Convert /edit or /formResponse or /viewform?usp=... to clean /viewform
    if (/\/(viewform|edit|formResponse)(\?.*)?(#.*)?$/i.test(clean)) {
      return clean.replace(/\/(viewform|edit|formResponse)(\?.*)?(#.*)?$/i, '/viewform');
    }
    if (!clean.endsWith('/viewform')) {
      return clean.replace(/\/+$/, '') + '/viewform';
    }
  }
  return clean;
}

export function getCustomGFormUrl(): string {
  try {
    const saved = localStorage.getItem(GFORM_STORAGE_KEY);
    if (saved && isValidGFormUrl(saved)) {
      return normalizeGFormViewUrl(saved);
    }
  } catch {}
  return DEFAULT_GFORM_VIEW_URL;
}

export function saveCachedGFormUrl(url: string): void {
  try {
    const normalized = normalizeGFormViewUrl(url);
    localStorage.setItem(GFORM_STORAGE_KEY, normalized);
  } catch {}
}

export function getGFormResponseUrl(overrideViewUrl?: string): string {
  const viewUrl = overrideViewUrl ? normalizeGFormViewUrl(overrideViewUrl) : getCustomGFormUrl();
  // Convert viewform or viewform?usp=... to formResponse
  if (viewUrl.includes('/viewform')) {
    return viewUrl.replace(/\/viewform.*$/, '/formResponse');
  }
  if (!viewUrl.endsWith('/formResponse')) {
    return viewUrl.replace(/\/$/, '') + '/formResponse';
  }
  return viewUrl;
}

export function saveCustomGFormUrl(url: string): { success: boolean; message: string } {
  try {
    const clean = url.trim();
    if (!isValidGFormUrl(clean)) {
      return {
        success: false,
        message: 'Link Google Form tidak valid. Pastikan link diawali https://docs.google.com/forms/... atau https://forms.gle/...',
      };
    }
    const normalized = normalizeGFormViewUrl(clean);
    localStorage.setItem(GFORM_STORAGE_KEY, normalized);
    return {
      success: true,
      message: 'Link Google Form baru berhasil disimpan dan diterapkan!',
    };
  } catch (e: any) {
    return {
      success: false,
      message: e.message || 'Gagal menyimpan link Google Form',
    };
  }
}

export function resetCustomGFormUrl(): void {
  try {
    localStorage.removeItem(GFORM_STORAGE_KEY);
  } catch {}
}

export async function fetchServerGFormUrl(): Promise<string | null> {
  // 1. Primary: Query Supabase Cloud Database row (__CONFIG_GFORM__)
  // Ensures Vercel, mobile devices, and Incognito browsers get the live updated link
  try {
    const supabaseUrl = `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE_DATA_PESERTA}?select=nama&nip=eq.${SUPABASE_GFORM_KEY}`;
    const res = await fetch(supabaseUrl, {
      method: 'GET',
      headers: {
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        'Accept': 'application/json',
      },
      cache: 'no-store',
    });

    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows) && rows.length > 0 && typeof rows[0]?.nama === 'string') {
        const rawUrl = rows[0].nama.trim();
        if (isValidGFormUrl(rawUrl)) {
          const normalized = normalizeGFormViewUrl(rawUrl);
          saveCachedGFormUrl(normalized);
          return normalized;
        }
      }
    }
  } catch (err) {
    console.warn('[GForm] Direct Supabase GForm fetch error:', err);
  }

  // 2. Secondary: Fallback to Express server API /api/gform/config
  try {
    const res = await fetch('/api/gform/config', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data.success && typeof data.gformUrl === 'string' && isValidGFormUrl(data.gformUrl)) {
        const normalized = normalizeGFormViewUrl(data.gformUrl);
        saveCachedGFormUrl(normalized);
        return normalized;
      }
    }
  } catch {
    // Ignore offline / static hosting 404
  }

  return null;
}

export async function saveServerGFormUrl(url: string): Promise<{
  success: boolean;
  url: string;
  message: string;
}> {
  const clean = url.trim();
  if (!isValidGFormUrl(clean)) {
    return {
      success: false,
      url: getCustomGFormUrl(),
      message: 'Link Google Form tidak valid. Pastikan link diawali https://docs.google.com/forms/... atau https://forms.gle/...',
    };
  }

  const normalized = normalizeGFormViewUrl(clean);
  saveCachedGFormUrl(normalized);
  triggerAppSync();

  let savedToCloud = false;

  // 1. Primary: Persist directly to Supabase Cloud Database row (__CONFIG_GFORM__)
  try {
    const patchRes = await fetch(
      `${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE_DATA_PESERTA}?nip=eq.${SUPABASE_GFORM_KEY}`,
      {
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation',
        },
        body: JSON.stringify({ nama: normalized }),
      }
    );

    if (patchRes.ok) {
      const patchData = await patchRes.json().catch(() => []);
      if (Array.isArray(patchData) && patchData.length > 0) {
        savedToCloud = true;
      }
    }

    if (!savedToCloud) {
      const postRes = await fetch(`${SUPABASE_URL}/rest/v1/${SUPABASE_TABLE_DATA_PESERTA}`, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation',
        },
        body: JSON.stringify({
          nip: SUPABASE_GFORM_KEY,
          nama: normalized,
          jenis_training: 'CONFIG',
          departemen: 'SYSTEM',
        }),
      });
      if (postRes.ok) {
        savedToCloud = true;
      }
    }
  } catch (err) {
    console.warn('[GForm] Error saving GForm URL to Supabase:', err);
  }

  // 2. Secondary: Also save to Express server API if running
  try {
    const res = await fetch('/api/gform/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gformUrl: normalized }),
    });
    if (res.ok) {
      await res.json().catch(() => null);
    }
  } catch {
    // Ignore static hosting 404
  }

  saveCachedGFormUrl(normalized);
  triggerAppSync();

  return {
    success: true,
    url: normalized,
    message: savedToCloud
      ? 'Link Google Form baru berhasil disimpan ke Cloud Database & langsung diterapkan ke seluruh peserta!'
      : 'Link Google Form baru berhasil disimpan dan diterapkan!',
  };
}

export async function resetServerGFormUrl(): Promise<{
  success: boolean;
  url: string;
  message: string;
}> {
  const res = await saveServerGFormUrl(DEFAULT_GFORM_VIEW_URL);
  return {
    success: res.success,
    url: DEFAULT_GFORM_VIEW_URL,
    message: 'Link Google Form berhasil dikembalikan ke tautan bawaan sistem untuk seluruh peserta.',
  };
}

// Mapping of questions and participant info to Google Form entry IDs
export const GFORM_ENTRY_IDS = {
  namaLengkap: 'entry.205349234',
  nik: 'entry.49005209',
  cabang: 'entry.1399581306',
  namaToko: 'entry.149171947',
  kodeToko: 'entry.997612142',
  jabatan: 'entry.2063893036',
  tanggalTest: 'entry.2048644142',
  jenisTest: 'entry.578389698',
  questions: {
    1: 'entry.2075241481',
    2: 'entry.1079212932',
    3: 'entry.903750346',
    4: 'entry.1751990565',
    5: 'entry.476677321',
    6: 'entry.1878333472',
    7: 'entry.1151811125',
    8: 'entry.2146043607',
    9: 'entry.1954368537',
    10: 'entry.2039919471',
    11: 'entry.432258187',
    12: 'entry.1762189',
    13: 'entry.578211796',
    14: 'entry.837041970',
    15: 'entry.415099477',
  } as Record<number, string>,
};

/**
 * Map raw participant jabatan to Google Form options:
 * ["SCG", "SCB", "MDP OPR", "SDP OPR", "CADANGAN OPR"]
 */
export function mapJabatanToGForm(jabatan?: string): string {
  const clean = (jabatan || '').toUpperCase();
  if (clean.includes('GRIL') || clean.includes('GIRL') || clean === 'SCG') {
    return 'SCG';
  }
  if (clean.includes('MDP')) {
    return 'MDP OPR';
  }
  if (clean.includes('SDP')) {
    return 'SDP OPR';
  }
  if (clean.includes('CADANGAN')) {
    return 'CADANGAN OPR';
  }
  return 'SCB';
}

/**
 * Map exam type to Google Form options:
 * ["PRE TEST", "POST TEST", "REMEDIAL 1", "REMEDIAL 2"]
 */
export function mapJenisTestToGForm(tipeUjian?: string): string {
  const clean = (tipeUjian || '').toUpperCase();
  if (clean.includes('PRE')) return 'PRE TEST';
  if (clean.includes('REMEDIAL 1')) return 'REMEDIAL 1';
  if (clean.includes('REMEDIAL 2')) return 'REMEDIAL 2';
  return 'POST TEST';
}

/**
 * Builds the URLSearchParams or FormData entries for Google Form submission
 */
export function buildGFormParams(result: ExamResult): URLSearchParams {
  const params = new URLSearchParams();

  // Basic Info
  params.append(GFORM_ENTRY_IDS.namaLengkap, result.nama || '-');
  params.append(GFORM_ENTRY_IDS.nik, String(result.nik || '').trim());
  params.append(GFORM_ENTRY_IDS.cabang, 'SBY');
  params.append(GFORM_ENTRY_IDS.namaToko, result.namaToko || 'Training Center');
  params.append(GFORM_ENTRY_IDS.kodeToko, result.kodeToko || 'TC');
  params.append(GFORM_ENTRY_IDS.jabatan, mapJabatanToGForm(result.jabatan));

  // Date
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  params.append(`${GFORM_ENTRY_IDS.tanggalTest}_year`, year);
  params.append(`${GFORM_ENTRY_IDS.tanggalTest}_month`, month);
  params.append(`${GFORM_ENTRY_IDS.tanggalTest}_day`, day);
  params.append(GFORM_ENTRY_IDS.tanggalTest, `${year}-${month}-${day}`);

  // Jenis Test
  params.append(GFORM_ENTRY_IDS.jenisTest, mapJenisTestToGForm(result.tipeUjian));

  // Answers 1 to 15
  const ansMap: Record<string | number, string> = result.jawabanPerSoal || {};
  for (let q = 1; q <= 15; q++) {
    const entryKey = GFORM_ENTRY_IDS.questions[q];
    if (entryKey) {
      let rawAns = (ansMap[q] || ansMap[String(q)] || '').toUpperCase().trim();
      if (!['A', 'B', 'C', 'D'].includes(rawAns)) {
        rawAns = 'A'; // Google Form requires an option from [A, B, C, D]
      }
      params.append(entryKey, rawAns);
    }
  }

  return params;
}

/**
 * Generate a prefilled URL for the Google Form so user/admin can open it in new tab
 */
export function getPrefilledGFormUrl(result: ExamResult, overrideViewUrl?: string): string {
  const params = buildGFormParams(result);
  const rawView = overrideViewUrl && isValidGFormUrl(overrideViewUrl)
    ? normalizeGFormViewUrl(overrideViewUrl)
    : getCustomGFormUrl();
  const separator = rawView.includes('?') ? '&' : '?';
  return `${rawView}${separator}usp=pp_url&${params.toString()}`;
}

/**
 * Submit participant result directly to Google Form
 */
export async function submitToGoogleForm(result: ExamResult): Promise<{
  success: boolean;
  message: string;
}> {
  // 1. Try server-side proxy first (bypasses CORS completely and verifies 200 OK)
  try {
    const customResponseUrl = getGFormResponseUrl();
    const serverRes = await fetch('/api/gform/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result, responseUrl: customResponseUrl }),
    });

    if (serverRes.ok) {
      const data = await serverRes.json();
      if (data.success) {
        return {
          success: true,
          message: data.message || 'Jawaban berhasil dikirim ke Google Form!',
        };
      }
    }
  } catch (err) {
    console.warn('[GForm] Server proxy submit failed, trying direct fallback:', err);
  }

  // 2. Direct client fallback with no-cors
  try {
    const params = buildGFormParams(result);
    const responseUrl = getGFormResponseUrl();
    await fetch(responseUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    return {
      success: true,
      message: 'Jawaban berhasil dikirim langsung ke Google Form!',
    };
  } catch (err: any) {
    console.error('[GForm] Direct submission failed:', err);
    return {
      success: false,
      message: err.message || 'Gagal mengirim ke Google Form.',
    };
  }
}
