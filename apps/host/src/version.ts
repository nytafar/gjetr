// The host's version, in its own module so short CLI commands need not load the host to print it.

/** Set when the release executable is built (scripts/build-bun-exe.sh --version); unset from source. */
declare const GJETR_HOST_VERSION: string | undefined;
export const VERSION: string = typeof GJETR_HOST_VERSION === 'string' ? GJETR_HOST_VERSION : '0.4.0';
