// Live child processes this process spawned whose arguments include `flag` (a tsgo API client's `--api` or `--async`)
const children = (flag: string): number => {
    let count = 0,
        handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();

    for (let i = 0, n = handles.length; i < n; i++) {
        let handle = handles[i] as { constructor: { name: string }; spawnargs?: string[] };

        if (handle.constructor.name === 'ChildProcess' && handle.spawnargs?.includes(flag)) {
            count++;
        }
    }

    return count;
};


export { children };
