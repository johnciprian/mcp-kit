import type { AuthorizationServer } from "./authorization.js";
import type { Login } from "./login.js";
export interface SignInRoutesOptions {
    authorization: AuthorizationServer;
    login: Login;
    /** The public origin, such as https://factory-mcp.example.dev. What the discovery documents name. */
    issuer: URL;
    /** The connector's address under it. */
    resource: URL;
    title: string;
    /** The end of "If you sign in, it can ...", for the login page. */
    grants: string;
    /** The caller's network address for a request, as the lockout and the limits count it. */
    addressOf: (request: Request) => string | undefined;
    /** Requests one address may make to the sign-in's addresses in a minute. */
    perMinute?: number;
    /** Told when a login succeeded, with the client's own name for itself and where the login came from. */
    onSignIn?: (signIn: {
        client: string;
        address: string | undefined;
    }) => void;
}
/** The most a request to the sign-in's addresses may carry. Nothing a client sends here is near it. */
export declare const MAX_BODY_BYTES: number;
/**
 * A request's body as text, refused once it is over the limit: by the length it announces before a
 * byte is read, and by counting while reading, for one that announces none or lies. These addresses
 * answer without a token, so a body is never read whole first and measured after.
 */
export declare function limitedBody(request: Request, limit?: number): Promise<string>;
/** The discovery documents (RFC 8414 and RFC 9728). */
export declare function discovery(options: Pick<SignInRoutesOptions, "issuer" | "resource" | "title">): {
    authorizationServer: {
        issuer: string;
        authorization_endpoint: string;
        token_endpoint: string;
        registration_endpoint: string;
        revocation_endpoint: string;
        response_types_supported: string[];
        grant_types_supported: string[];
        code_challenge_methods_supported: string[];
        token_endpoint_auth_methods_supported: string[];
        revocation_endpoint_auth_methods_supported: string[];
        client_id_metadata_document_supported: boolean;
    };
    protectedResource: {
        resource: string;
        authorization_servers: string[];
        bearer_methods_supported: string[];
        resource_name: string;
    };
};
export declare function signInRoutes(options: SignInRoutesOptions): (request: Request) => Promise<Response | undefined>;
