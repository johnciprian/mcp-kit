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
}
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
