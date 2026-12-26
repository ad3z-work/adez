import localforage from 'localforage';
import type { DerivAccount } from './derivws-accounts.service';

const marker = 'deriv.rememberedLogin';
const tab = 'deriv.loginVersion';
let storage: ReturnType<typeof localforage.createInstance> | undefined;
function deviceVault() {
    return storage ??= localforage.createInstance({ name: 'deriv-device-login', driver: localforage.INDEXEDDB });
}
type RecordData = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

export function forgetDevice() {
    const version = localStorage.getItem(marker);
    sessionStorage.removeItem(tab);
    localStorage.removeItem(marker);
    if (version) void deviceVault().removeItem(version).catch(() => undefined);
}

export async function rememberDevice(token: string, account: DerivAccount, accounts = [account]) {
    const vault = deviceVault();
    const version = crypto.randomUUID();
    const previous = localStorage.getItem(marker);
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = new TextEncoder().encode(JSON.stringify({ token, account, accounts }));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    await vault.setItem(version, { key, iv, data });
    if (localStorage.getItem(marker) !== previous || sessionStorage.getItem('deriv_personal_access_token') !== token) {
        await vault.removeItem(version);
        return;
    }
    sessionStorage.setItem(tab, version);
    localStorage.setItem(marker, version);
    if (previous) void vault.removeItem(previous).catch(() => undefined);
}

export async function restoreDevice() {
    const version = localStorage.getItem(marker);
    const prior = sessionStorage.getItem(tab);
    if (prior && prior !== version) {
        sessionStorage.removeItem('deriv_personal_access_token');
        sessionStorage.removeItem('deriv_accounts');
        sessionStorage.removeItem(tab);
    }
    if (!version || new URLSearchParams(location.search).has('code')) return;
    const saved = await deviceVault().getItem<RecordData>(version);
    if (!saved) return;
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, saved.key, saved.data);
    const { token, account, accounts = [account] } = JSON.parse(new TextDecoder().decode(bytes));
    if (localStorage.getItem(marker) !== version || !token || !account?.account_id) return;
    sessionStorage.setItem(tab, version);
    sessionStorage.setItem('deriv_personal_access_token', token);
    const selected = accounts.find((item: DerivAccount) => item.account_id === localStorage.getItem('active_loginid')) ?? account;
    sessionStorage.setItem('deriv_accounts', JSON.stringify(accounts));
    localStorage.setItem('active_loginid', selected.account_id);
    localStorage.setItem('account_type', selected.account_type);
}

export function watchDeviceLogout() {
    window.addEventListener('storage', event => {
        if ((event.key === marker || event.key === null) && sessionStorage.getItem(tab) &&
            localStorage.getItem(marker) !== sessionStorage.getItem(tab)) {
            sessionStorage.removeItem('deriv_personal_access_token');
            sessionStorage.removeItem('deriv_accounts');
            sessionStorage.removeItem(tab);
            window.location.reload();
        }
    });
}
