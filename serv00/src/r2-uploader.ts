import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { RunnerConfig } from "./config.js";
import type { R2Uploader } from "./types.js";

/**
 * Step [5]: Direct S3-compatible upload from Serv00 Compute Node -> Cloudflare R2.
 */
export class CloudflareR2Uploader implements R2Uploader {
  private readonly client: S3Client;
  private readonly bucketName: string;

  constructor(params: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucketName: string;
  }) {
    if (!params.accountId || !params.accessKeyId || !params.secretAccessKey) {
      throw new Error(
        "R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY are required (or set R2_DRY_RUN=true)",
      );
    }

    this.bucketName = params.bucketName;
    this.client = new S3Client({
      region: "auto",
      endpoint: `https://${params.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
      },
    });
  }

  async upload(params: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<{ r2Key: string; sizeBytes: number }> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: params.key,
        Body: params.body,
        ContentType: params.contentType,
      }),
    );
    return {
      r2Key: params.key,
      sizeBytes: params.body.length,
    };
  }
}

export class DryRunR2Uploader implements R2Uploader {
  async upload(params: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<{ r2Key: string; sizeBytes: number }> {
    console.log(
      JSON.stringify({
        message: "R2_DRY_RUN upload skipped",
        r2_key: params.key,
        content_type: params.contentType,
        size_bytes: params.body.length,
      }),
    );
    return {
      r2Key: params.key,
      sizeBytes: params.body.length,
    };
  }
}

export function createR2Uploader(config: RunnerConfig): R2Uploader {
  if (config.r2DryRun) {
    return new DryRunR2Uploader();
  }
  return new CloudflareR2Uploader({
    accountId: config.r2AccountId,
    accessKeyId: config.r2AccessKeyId,
    secretAccessKey: config.r2SecretAccessKey,
    bucketName: config.r2BucketName,
  });
}
