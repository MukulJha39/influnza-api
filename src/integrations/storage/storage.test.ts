import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { contentDisposition } from './index';
import { awsEncode, presignS3 } from './s3Presign';

describe('S3 presigned URLs', () => {
  test('matches the AWS documentation example (GET, query-string auth)', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    const url = presignS3(
      { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' },
      { method: 'GET', endpoint: 'https://examplebucket.s3.amazonaws.com', key: 'test.txt', expiresSeconds: 86400, now: new Date('2013-05-24T00:00:00Z') },
    );
    assert.equal(
      url,
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
  });

  test('encodes keys and dispositions the way AWS expects', () => {
    assert.equal(awsEncode("a b(1)!*'.mp4"), 'a%20b%281%29%21%2A%27.mp4');
    assert.equal(contentDisposition('Reel draft "final" ₹.mp4', true), `inline; filename="Reel draft _final_ _.mp4"; filename*=UTF-8''Reel%20draft%20%22final%22%20%E2%82%B9.mp4`);
  });
});
