import { setTimeout as sleep } from 'node:timers/promises';

const beforeConnect = new Set(['EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const interrupted = new Set(['ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

function transient(error, readOnly) {
    if (!error) return false;
    if (error.sourceError || error.cause) return transient(error.sourceError || error.cause, readOnly);
    if (error.errors?.length) return error.errors.every(item => transient(item, readOnly));
    if (beforeConnect.has(error.code)) return true;
    // A response lost after a write could mean the write already committed.
    if (error.code === 'ETIMEDOUT' && error.syscall === 'connect') return true;
    return readOnly && (interrupted.has(error.code) || error.message === 'fetch failed');
}

// The worker uses plain tagged statements. Recreate the Neon request on every try.
export function retryWorkerSql(query, wait = sleep) {
    return async (strings, ...values) => {
        const readOnly = /^\s*SELECT\s+[\w,\s]+\s+FROM\s+(videos|video_versions)\b/i.test(strings[0]);
        for (let attempt = 1; ; attempt++) {
            try {
                return await query(strings, ...values);
            } catch (error) {
                if (attempt >= 4 || !transient(error, readOnly)) throw error;
                const delay = 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
                console.warn(`[DB] Connection interrupted. Retry ${attempt}/3 in ${delay}ms`);
                await wait(delay);
            }
        }
    };
}
