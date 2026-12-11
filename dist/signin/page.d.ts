/** The login page. No script, no frame, no load from elsewhere. */
export declare function escapeHtml(value: string): string;
export declare const PAGE_HEADERS: Record<string, string>;
export declare function loginPage(input: {
    /** The server's name, such as "AI Factory". */
    title: string;
    /** Who asks, as the client names itself. */
    client: string;
    /** The host the code goes back to. */
    returnsTo: string;
    /** What signing in lets the client do, as the end of the sentence "If you sign in, it can ...". */
    grants: string;
    /** The request's own fields, sent back with the form. */
    hidden: Record<string, string | undefined>;
    error?: string;
}): string;
/** What a browser sees at the server's own address: that it is up, and how to add it in Claude. */
export declare function welcomePage(input: {
    title: string;
    connectorUrl: string;
    icon?: string;
}): string;
