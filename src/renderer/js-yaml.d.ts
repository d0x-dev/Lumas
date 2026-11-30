declare module 'js-yaml' {
  export const FAILSAFE_SCHEMA: object
  export function load(source: string, options: { schema: object }): unknown
}
