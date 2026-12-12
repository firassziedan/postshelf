// The data layer, for components: every hook and cache helper they use comes from here. The parts live in
// keys.ts (cache keys, paging), postsQueries.ts (reading), neighbors.ts (the post before or after one),
// optimistic.ts (per-post edits shown at once) and mutations.ts (every write).

export { LIST_KEYS, PAGE_SIZE, queryKeys } from './keys.ts';
export {
  countsOptions,
  postIdsOptions,
  postOptions,
  postsWindowOptions,
  useCounts,
  useFolders,
  useImports,
  useLabels,
  usePost,
  usePostsWindow,
  useProfile,
  useProfiles,
} from './postsQueries.ts';
export type { PostIds, PostsPage } from './postsQueries.ts';
export { neighborIdOptions } from './neighbors.ts';
export {
  useBulk,
  useCommitImport,
  useCreateFolder,
  useCreateLabel,
  useDeleteFolder,
  useDeleteLabel,
  useDiscardImport,
  useSetPostFolder,
  useSetPostLabel,
  useUpdateFolder,
  useUpdateLabel,
  useUpdatePost,
  useUploadImport,
} from './mutations.ts';
export type { UploadImportVars } from './mutations.ts';
