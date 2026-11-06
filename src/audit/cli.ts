import { main } from './audit';


process.exitCode = await main(process.argv.slice(2), { cwd: process.cwd(), stderr: process.stderr, stdout: process.stdout });
