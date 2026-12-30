import { mkdir, opendir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const root = () =>
  process.env.BLOG_MEDIA_ROOT ?? join(process.cwd(), ".local", "cms-uploads");
const configuredPrefix = () => {
  const value = process.env.BLOG_S3_PREFIX ?? "";
  if (value && (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/$/.test(value)))
    throw new Error("BLOG_S3_PREFIX must be a safe relative S3 prefix ending in slash");
  return value;
};
type Client = Pick<S3Client, "send">;

export function s3MediaStorage(client: Client, bucket: string, prefix = configuredPrefix()) {
  const allocatedKeys = new Set<string>();
  const privatePrefix = prefix + "media/private/blog/",
    publicPrefix = prefix + "media/public/blog/",
    legacyMetadataPrefix = prefix + "blog-uploads/metadata/",
    legacyContentPrefix = prefix + "blog-uploads/content/";
  const contentKey = (id: string) => privatePrefix + id + "/content";
  const metadataKey = (id: string) => privatePrefix + id + "/metadata.json";
  const read = async (keys: string[]) => {
    for (const key of keys)
      try {
        const response = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
        );
        if (!response.Body) throw new Error("Missing S3 object body");
        return Buffer.from(await response.Body.transformToByteArray());
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !["NoSuchKey", "NotFound"].includes(error.name)
        )
          throw error;
      }
    const missing = new Error("Media not found") as NodeJS.ErrnoException;
    missing.code = "ENOENT";
    throw missing;
  };
  const list = async (prefix: string, suffix: string) => {
    const result: string[] = [];
    let token: string | undefined;
    do {
      const response = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: 1000,
        }),
      );
      for (const item of response.Contents ?? [])
        if (item.Key?.endsWith(suffix))
          result.push(item.Key.slice(prefix.length, -suffix.length));
      token = response.IsTruncated ? response.NextContinuationToken : undefined;
      if (response.IsTruncated && !token)
        throw new Error("Incomplete S3 media listing");
    } while (token);
    return result;
  };
  const keyFromMetadata = async (id: string) => {
    try {
      const value = JSON.parse((await read([metadataKey(id)])).toString("utf8")) as { storageKey?: unknown };
      if (typeof value.storageKey === "string" && value.storageKey.startsWith(prefix) && !value.storageKey.includes("..")) return value.storageKey;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return contentKey(id);
  };
  const readableKey = (metadata: Record<string, unknown>) => {
    const source = metadata.source && typeof metadata.source === "object" ? metadata.source as Record<string, unknown> : {};
    const sourcePath = typeof source.path === "string" ? source.path : "";
    const match = /^(\d{4})\/(\d{2})\//.exec(sourcePath);
    const date = typeof source.uploadedAt === "string" ? source.uploadedAt : typeof metadata.createdAt === "string" ? metadata.createdAt : "";
    const dated = /^(\d{4})-(\d{2})/.exec(date);
    const year = match?.[1] ?? dated?.[1] ?? "undated";
    const month = match?.[2] ?? dated?.[2] ?? "unknown";
    const rawFolder = typeof metadata.folder === "string" ? metadata.folder : "uncategorized";
    const folder = rawFolder === "blog" ? "blogs" : rawFolder === "pages" ? "websites" : rawFolder;
    const rawName = sourcePath.split("/").at(-1) || (typeof metadata.label === "string" ? metadata.label : "media-file");
    const filename = rawName.normalize("NFKC").replace(/[\\/\0\r\n?#]/g, "_").replace(/^\.+$/, "media-file");
    return `${prefix}media/private/${folder}/${year}/${month}/${filename}`;
  };
  const unusedKey = async (initial: string) => {
    const dot = initial.lastIndexOf("."), stem = dot > initial.lastIndexOf("/") ? initial.slice(0, dot) : initial, ext = stem === initial ? "" : initial.slice(dot);
    for (let index = 1; index < 10000; index++) {
      const key = index === 1 ? initial : `${stem}-${index}${ext}`;
      if (allocatedKeys.has(key)) continue;
      allocatedKeys.add(key);
      try { await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })); }
      catch (error) {
        if (error instanceof Error && ["NoSuchKey", "NotFound"].includes(error.name)) return key;
        allocatedKeys.delete(key);
        throw error;
      }
      allocatedKeys.delete(key);
    }
    throw new Error("Unable to allocate a unique readable S3 object key");
  };
  return {
    async list() {
      const current = await list(privatePrefix, "/metadata.json");
      const legacy = await list(legacyMetadataPrefix, ".json");
      return [...new Set([...current, ...legacy])];
    },
    metadata: (id: string) =>
      read([metadataKey(id), legacyMetadataPrefix + id + ".json"]),
    async content(id: string) {
      return read([await keyFromMetadata(id), contentKey(id), legacyContentPrefix + id]);
    },
    async write(id: string, bytes: Buffer, mime: string, metadata: string) {
      const parsed = JSON.parse(metadata) as Record<string, unknown>;
      const storageKey = typeof parsed.storageKey === "string" && parsed.storageKey.startsWith(prefix)
        ? parsed.storageKey
        : prefix ? await unusedKey(readableKey(parsed)) : contentKey(id);
      const storedMetadata = JSON.stringify({ ...parsed, storageKey });
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: storageKey,
          Body: bytes,
          ContentType: mime,
          ChecksumAlgorithm: "SHA256",
        }),
      );
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: metadataKey(id),
            Body: storedMetadata,
            ContentType: "application/json",
            ChecksumAlgorithm: "SHA256",
          }),
        );
      } catch (error) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
        throw error;
      }
    },
    async publish(id: string) {
      const sourceKey = await keyFromMetadata(id);
      const destinationKey = sourceKey.startsWith(prefix + "media/private/")
        ? prefix + "media/public/" + sourceKey.slice((prefix + "media/private/").length)
        : publicPrefix + id + "/content";
      const copy = async (key: string) =>
        client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: destinationKey,
            CopySource: `${bucket}/${key}`,
            ChecksumAlgorithm: "SHA256",
          }),
        );
      try {
        await copy(sourceKey);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !["NoSuchKey", "NotFound"].includes(error.name)
        )
          throw error;
        await copy(legacyContentPrefix + id);
      }
    },
  };
}

function localMediaStorage() {
  return {
    async list() {
      await mkdir(root(), { recursive: true });
      const result: string[] = [];
      const directory = await opendir(root());
      for await (const file of directory) {
        if (file.isFile() && file.name.endsWith(".json"))
          result.push(file.name.slice(0, -5));
      }
      return result;
    },
    metadata: (id: string) => readFile(join(root(), id + ".json")),
    content: (id: string) => readFile(join(root(), id)),
    async write(id: string, bytes: Buffer, _mime: string, metadata: string) {
      await mkdir(root(), { recursive: true });
      await writeFile(join(root(), id), bytes, { flag: "wx" });
      try {
        await writeFile(join(root(), id + ".json"), metadata, { flag: "wx" });
      } catch (error) {
        await unlink(join(root(), id));
        throw error;
      }
    },
    async publish(_id: string) {},
  };
}
type Store = ReturnType<typeof localMediaStorage>;
export function withLegacyLocalMedia(primary: Store, legacy: Store): Store {
  const read = async (id: string, kind: "content" | "metadata") => {
    try {
      return await primary[kind](id);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return legacy[kind](id);
    }
  };
  return {
    async list() {
      return [
        ...new Set([...(await primary.list()), ...(await legacy.list())]),
      ];
    },
    metadata: (id) => read(id, "metadata"),
    content: (id) => read(id, "content"),
    write: (id, bytes, mime, metadata) =>
      primary.write(id, bytes, mime, metadata),
    publish: (id) => primary.publish(id),
  };
}

export function publicMediaUrl(idOrKey: string) {
  if (idOrKey.startsWith("dev/media/private/")) {
    const bucket = process.env.BLOG_S3_BUCKET, region = process.env.BLOG_S3_REGION;
    if (!bucket || !region) return null;
    const publicKey = "dev/media/public/" + idOrKey.slice("dev/media/private/".length);
    return new URL(publicKey.split("/").map(encodeURIComponent).join("/"), `https://${bucket}.s3.${region}.amazonaws.com`).href;
  }
  const base = process.env.MEDIA_PUBLIC_BASE_URL;
  if (!base) return null;
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("MEDIA_PUBLIC_BASE_URL must be an HTTPS origin");
  return new URL(`/media/public/blog/${idOrKey}/content`, url.origin).href;
}
let cached: { key: string; store: Store } | undefined;
export function mediaStorage() {
  const backend = process.env.BLOG_MEDIA_BACKEND ?? "local";
  if (backend === "local") return localMediaStorage();
  if (backend !== "s3") throw new Error("Invalid Blog media backend");
  const bucket = process.env.BLOG_S3_BUCKET,
    region = process.env.BLOG_S3_REGION;
  if (!bucket || !region)
    throw new Error("S3 Blog media requires bucket and region");
  const prefix = configuredPrefix();
  const key = bucket + "\n" + region + "\n" + prefix;
  if (cached?.key !== key)
    cached = {
      key,
      store: withLegacyLocalMedia(
        s3MediaStorage(new S3Client({ region }), bucket, prefix),
        localMediaStorage(),
      ),
    };
  return cached.store;
}
