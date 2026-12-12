// Node 26 exports the SQLite connection class as `Database` (alias of `DatabaseSync`), and the
// project imports it under that name. @types/node (26.6.x) only declares `DatabaseSync`, so
// declare the alias here for the type checker; at runtime the export already exists.
declare module 'node:sqlite' {
  const Database: typeof DatabaseSync;
  type Database = DatabaseSync;
}
