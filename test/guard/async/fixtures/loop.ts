declare function step(n: number): Promise<void>;

declare function stepWith(n: number, signal: AbortSignal): Promise<void>;

async function work(n: number, signal?: AbortSignal): Promise<void> {
    await fetch(`/x/${n}`, { signal });
}


// --- findings ---

export async function drainUnchecked(items: number[], signal: AbortSignal): Promise<void> {
    for (let item of items) {
        await step(item);
    }

    void signal;
}

export async function pollUnchecked(signal: AbortSignal): Promise<void> {
    let n = 0;

    while (n < 10) {
        await step(n++);
    }

    void signal;
}

export async function streamUnchecked(source: AsyncIterable<number>, signal?: AbortSignal): Promise<void> {
    for await (let value of source) {
        void value;
    }

    void signal;
}

// One finding, on the outer loop.
export async function nestedUnchecked(rows: number[][], signal: AbortSignal): Promise<void> {
    for (let row of rows) {
        for (let cell of row) {
            await step(cell);
        }
    }

    void signal;
}

// --- silent ---

export async function checksAborted(items: number[], signal: AbortSignal): Promise<void> {
    for (let item of items) {
        if (signal.aborted) {
            return;
        }

        await step(item);
    }
}

export async function throwsIfAborted(items: number[], signal: AbortSignal): Promise<void> {
    for (let item of items) {
        signal.throwIfAborted();
        await step(item);
    }
}

export async function conditionChecks(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
        await step(0);
    }
}

export async function forwardsInLoop(items: number[], signal: AbortSignal): Promise<void> {
    for (let item of items) {
        await work(item, signal);
    }
}

export async function forwardsAlias(items: number[], signal: AbortSignal): Promise<void> {
    let combined = AbortSignal.any([signal, AbortSignal.timeout(5000)]);

    for (let item of items) {
        await stepWith(item, combined);
    }
}

export async function destructured(items: number[], { signal }: { signal: AbortSignal }): Promise<void> {
    for (let item of items) {
        await work(item, signal);
    }
}

export async function holdsNoSignal(items: number[]): Promise<void> {
    for (let item of items) {
        await step(item);
    }
}

export async function loopWithoutAwait(items: number[], signal: AbortSignal): Promise<number> {
    let total = 0;

    for (let item of items) {
        total += item;
    }

    await work(total, signal);

    return total;
}

export async function awaitInCallback(items: number[], signal: AbortSignal): Promise<void> {
    for (let item of items) {
        setTimeout(async () => {
            await step(item);
        }, 0);
    }

    await work(0, signal);
}

// The dropped-signal finding on `work` covers this loop.
export async function droppedInLoop(items: number[], signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
        return;
    }

    for (let item of items) {
        await work(item);
    }
}
