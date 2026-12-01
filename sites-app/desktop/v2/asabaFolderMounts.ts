export const MAX_MOUNTED_FOLDERS = 5;
export const emptyMountedFolders: string[] = [];

export function mergeMountedFolders(current: string[], added: string[], windows: boolean) {
  const key = (path: string) => windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  const merged = new Map(current.map((path) => [key(path), path]));
  for (const path of added) if (!merged.has(key(path))) merged.set(key(path), path);
  if (merged.size > MAX_MOUNTED_FOLDERS) throw new Error("最多可挂载 5 个文件夹。");
  return [...merged.values()];
}
