/** Un `CacheStorage` en memoria, para probar lo que se guarda en el equipo sin un navegador. */
export const ORIGIN = 'https://registro.test';
export const absolute = (key: string | { url: string }) =>
  new URL(typeof key === 'string' ? key : key.url, ORIGIN).href;

export function fakeCaches(fetcher?: (url: string) => Promise<Response> | Response) {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      match: async (key: string) => store.get(absolute(key))?.clone(),
      put: async (key: string, value: Response) => void store.set(absolute(key), value),
      add: async (key: string) => {
        const response = await fetcher!(absolute(key));
        if (!response.ok) throw new TypeError('no se pudo guardar');
        store.set(absolute(key), response);
      },
      delete: async (key: string | { url: string }) => store.delete(absolute(key)),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (key: string, { cacheName }: { cacheName: string }) =>
      stores.get(cacheName)?.get(absolute(key))?.clone(),
  };
  return { stores, caches };
}
