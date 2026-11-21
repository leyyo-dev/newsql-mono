/** The default port of a NewSQL database, given when nothing else gives one. */
export interface NewsqlPorts {
  /**
   * The options with `port` set to `defaultPort` when neither they nor the library options of
   * `.native(...)` give one; the options as they are otherwise.
   */
  withDefault<O extends { readonly port?: number | undefined }>(
    options: O,
    library: unknown,
    defaultPort: number,
  ): O;
}
class NewsqlPortsImpl implements NewsqlPorts {
  withDefault<O extends { readonly port?: number | undefined }>(
    options: O,
    library: unknown,
    defaultPort: number,
  ): O {
    const libraryPort =
      typeof library === 'object' && library !== null && 'port' in library
        ? library.port
        : undefined;
    return options.port !== undefined || libraryPort !== undefined
      ? options
      : { ...options, port: defaultPort };
  }
}

/** Gives the NewSQL drivers their default ports. */
export const newsqlPorts: NewsqlPorts = new NewsqlPortsImpl();
