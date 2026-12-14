// A named import of one field: the bundler inlines the string, so nothing reads package.json at
// runtime and nothing else of the file reaches the bundle.
import { version } from '../package.json';

/** `@boldare/askdare`'s own version, inlined at build time. */
export const PACKAGE_VERSION: string = version;
