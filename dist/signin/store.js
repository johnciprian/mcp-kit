/**
 * Who is signed in: one JSON file, mode 0600, replaced atomically.
 *
 * Three rules, taken over from the iCloud Mail server this library started from:
 *
 *  - **Everything persists.** A restart that forgets a client or a token signs the phone out; a
 *    restart that forgets a revocation or a lockout is a security hole. Every change is on disk
 *    before the call that made it returns.
 *  - **The file is not a set of working credentials.** Codes and tokens are kept as SHA-256 hashes.
 *  - **Writes cannot land out of order.** They are chained, and each writes the state as it is when
 *    its turn comes, to a new temporary file that is then renamed over the real one.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { nowSeconds } from "./secrets.js";
function emptyState() {
    return {
        clients: {},
        codes: {},
        accessTokens: {},
        refreshTokens: {},
        spentRefreshTokens: {},
        grants: {},
        login: { failures: 0, lockouts: 0, lockedUntil: 0, lastTotpStep: 0, addresses: {} },
    };
}
export class SignInStore {
    path;
    state;
    chain = Promise.resolve();
    constructor(path, state) {
        this.path = path;
        this.state = state;
    }
    /** Read the file, or start empty if there is none yet. Nothing is created until the first write. */
    static async open(path) {
        let text;
        try {
            text = await readFile(path, "utf8");
        }
        catch (error) {
            if (error.code === "ENOENT")
                return new SignInStore(path, emptyState());
            throw error;
        }
        // Merged over an empty state, so a file written before a section existed still loads.
        const parsed = JSON.parse(text);
        return new SignInStore(path, { ...emptyState(), ...parsed, login: { ...emptyState().login, ...parsed.login } });
    }
    /** Persist the current state. Resolves once it is on disk. */
    save() {
        const write = async () => {
            this.prune();
            await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
            const temporary = `${this.path}.${randomUUID()}.tmp`;
            // `wx`: it cannot be an existing file, or a symlink someone planted.
            await writeFile(temporary, JSON.stringify(this.state), { flag: "wx", mode: 0o600 });
            await rename(temporary, this.path);
        };
        const next = this.chain.then(write);
        // A failed write must not poison every later one, but must reach the caller whose change it lost.
        this.chain = next.catch(() => undefined);
        return next;
    }
    /** Drop what has expired, so the file does not grow forever. */
    prune() {
        const now = nowSeconds();
        const tables = [
            this.state.codes,
            this.state.accessTokens,
            this.state.refreshTokens,
            this.state.spentRefreshTokens,
        ];
        for (const table of tables) {
            for (const [key, entry] of Object.entries(table)) {
                if (entry.expiresAt <= now)
                    delete table[key];
            }
        }
    }
}
