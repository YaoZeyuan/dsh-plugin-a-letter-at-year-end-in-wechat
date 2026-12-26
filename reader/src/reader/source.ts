/** A local data source explicitly selected by the DSH owner. */
export interface Source {
  account: string
  databasePath: string
  manifestPath?: string
  manifestBytes?: Uint8Array
}
