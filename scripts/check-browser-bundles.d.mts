export declare const ALLOWED_IMPORTS: Readonly<Record<string, readonly string[]>>;
/** Import and Node-global violations in browser packages, as "file: problem" lines. */
export declare function findViolations(): string[];
