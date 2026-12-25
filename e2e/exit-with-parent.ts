/**
 * Loaded into every process the tests start (see run() in server.ts). Its standard input is a pipe
 * held by the test worker, so it closes however the worker ends, even when it is killed.
 */
process.stdin.on('end', () => process.exit()).on('error', () => process.exit());
process.stdin.resume();
// Reading must not keep a process alive that is otherwise finished.
(process.stdin as import('node:net').Socket).unref?.();
