import { run } from './audit';


try {
    let { code, output } = await run(process.argv.slice(2));

    process.stdout.write(output);
    process.exitCode = code;
}
catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
}
