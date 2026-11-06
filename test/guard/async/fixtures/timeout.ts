import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';


// A third-party leaf that shares `node:net`'s `connect` key; it is not Node's.
declare function connect(port: number): Promise<void>;

declare function sleep(ms: number): Promise<never>;


// --- findings ---

export async function bareFetch(): Promise<Response> {
    return await fetch('/x');
}

export async function literalWithoutDeadline(): Promise<Response> {
    return await fetch('/x', { method: 'POST' });
}

export function executorGet(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
        https.get(url, (res) => resolve(res.statusCode ?? 0)).on('error', reject);
    });
}

export function executorConnect(port: number): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        let socket = net.connect(port);

        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
    });
}

export function executorSocket(url: string): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        let ws = new WebSocket(url);

        ws.onopen = () => resolve(ws);
        ws.onerror = reject;
    });
}

// --- silent ---

export async function timeoutSignal(): Promise<Response> {
    return await fetch('/x', { signal: AbortSignal.timeout(5000) });
}

export async function controllerSignal(): Promise<Response> {
    let controller = new AbortController(),
        timer = setTimeout(() => controller.abort(), 5000);

    try {
        return await fetch('/x', { method: 'GET', signal: controller.signal });
    }
    finally {
        clearTimeout(timer);
    }
}

// The dropped-signal check owns this one.
export async function heldDrops(signal: AbortSignal): Promise<Response> {
    if (signal.aborted) {
        throw signal.reason;
    }

    return await fetch('/held');
}

export async function heldForwards(signal: AbortSignal): Promise<Response> {
    return await fetch('/x', { signal });
}

export async function receivesOptions(options: { signal?: AbortSignal }): Promise<Response> {
    return await fetch('/x', { signal: options.signal });
}

export async function receivesOptionsBag(options: { signal?: AbortSignal }): Promise<void> {
    await fetch('/x');
    void options;
}

export async function passedInit(init: RequestInit): Promise<Response> {
    return await fetch('/x', init);
}

export async function spreadInit(init: RequestInit): Promise<Response> {
    return await fetch('/x', { ...init, method: 'POST' });
}

export async function passedRequest(request: Request): Promise<Response> {
    return await fetch(request);
}

export function returnedUnawaited(): Promise<Response> {
    return fetch('/x');
}

export async function raced(): Promise<Response> {
    return await Promise.race([fetch('/x'), sleep(5000)]);
}

export async function closureInHolder(signal: AbortSignal): Promise<void> {
    let run = async (): Promise<void> => {
        await fetch('/x');
    };

    if (!signal.aborted) {
        await run();
    }
}

export function executorTimeoutOption(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
        http.request(url, { timeout: 5000 }, (res) => resolve(res.statusCode ?? 0)).on('error', reject).end();
    });
}

export function executorSetTimeout(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
        let req = http.get(url, (res) => resolve(res.statusCode ?? 0));

        req.setTimeout(5000, () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

export function executorTimer(url: string): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        let ws = new WebSocket(url);

        setTimeout(() => reject(new Error('timeout')), 5000);
        ws.onopen = () => resolve(ws);
    });
}

export function executorHeldSignal(url: string, signal: AbortSignal): Promise<number> {
    return new Promise((resolve, reject) => {
        https.get(url, { signal }, (res) => resolve(res.statusCode ?? 0)).on('error', reject);
    });
}

export function outsideExecutor(url: string): http.ClientRequest {
    return http.get(url);
}

export async function thirdPartyConnect(): Promise<void> {
    await connect(80);
}
