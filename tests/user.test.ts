import { access, writeFile } from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { User } from '../src/app/modules/user/user.model';
import { deleteFile } from '../src/shared/storage';
import {
  api,
  bearer,
  connect,
  createUser,
  disconnect,
  login,
  PASSWORD,
  reset,
} from './helpers';

beforeAll(connect);
beforeEach(reset);
afterAll(disconnect);

const update = (token: string) =>
  api.patch('/api/v1/user/update-profile').set('Authorization', bearer(token));

describe('update-profile', () => {
  it('cannot change role, password, image path or verification', async () => {
    await createUser();
    const { access_token } = await login();
    const attack = { role: 'ADMIN', password: 'hacked', image: '/../.env' };

    const direct = await update(access_token).send({ name: 'New', ...attack });
    expect(direct.status).toBe(200);
    const nested = await update(access_token).field(
      'data',
      JSON.stringify({ name: 'Newer', ...attack }),
    );
    expect(nested.status).toBe(200);

    expect(await User.findOne({})).toMatchObject({
      name: 'Newer',
      role: 'USER',
      image: '',
    });
    expect(await login('user@example.com', PASSWORD)).toBeDefined();
  });

  it('re-encodes images, serves them and deletes the old one', async () => {
    await createUser();
    const { access_token } = await login();
    const png = await sharp({
      create: { width: 20, height: 10, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();

    // A hostile name and type are irrelevant: only the content counts.
    const upload = () =>
      update(access_token).attach('image', png, {
        filename: '../../evil.html',
        contentType: 'image/png',
      });
    const first = (await upload()).body.data.image as string;
    expect(first).toMatch(/^\/images\/[\w-]+\.webp$/);
    const served = await api.get(first);
    expect(served.headers['content-type']).toBe('image/webp');

    const second = (await upload()).body.data.image as string;
    expect((await api.get(first)).status).toBe(404);
    await deleteFile(second);
  });

  it('rejects HTML that claims to be an image', async () => {
    await createUser();
    const { access_token } = await login();
    const res = await update(access_token).attach(
      'image',
      Buffer.from('<script>alert(1)</script>'),
      { filename: 'x.html', contentType: 'image/png' },
    );
    expect(res.status).toBe(400);
  });

  it('requires authentication before it reads an upload', async () => {
    const res = await api
      .patch('/api/v1/user/update-profile')
      .attach('image', Buffer.alloc(10), 'x.png');
    expect(res.status).toBe(401);
  });
});

it('deleteFile never leaves the uploads directory', async () => {
  const outside = path.join(process.cwd(), 'traversal-test.tmp');
  await writeFile(outside, '');
  try {
    await deleteFile('/../traversal-test.tmp');
    await deleteFile('/images/../../traversal-test.tmp');
    await expect(access(outside)).resolves.toBeUndefined();
  } finally {
    const { rm } = await import('fs/promises');
    await rm(outside);
  }
});

describe('listing and search', () => {
  it('lists users for admins only, paginated and without secrets', async () => {
    await createUser({ email: 'admin@example.com', role: 'ADMIN' });
    await createUser({ name: 'Ann (x)' });
    const list = async (token: string, query = '') =>
      api
        .get(`/api/v1/user/all-user${query}`)
        .set('Authorization', bearer(token));

    const user = await login();
    expect((await list(user.access_token)).status).toBe(403);

    const admin = await login('admin@example.com');
    const page = await list(admin.access_token, '?limit=1');
    expect(page.body.data).toHaveLength(1);
    expect(page.body.meta).toMatchObject({ total_data: 2, total_data_page: 2 });
    expect(page.body.data[0].password).toBeUndefined();

    const found = await list(admin.access_token, '?searchTerm=ann%20(');
    expect(found.body.data).toHaveLength(1);
    expect((await list(admin.access_token, '?limit=100000')).status).toBe(400);
  });

  it('phone search is exact and returns public fields only', async () => {
    await createUser();
    await createUser({ email: 'b@b.co', phone: '+8801700000000', name: 'Bea' });
    const { access_token } = await login();
    const search = (term: string) =>
      api
        .get('/api/v1/user/user-search')
        .query({ searchTerm: term })
        .set('Authorization', bearer(access_token));

    const [match] = (await search('+8801700000000')).body.data;
    expect(Object.keys(match).sort()).toEqual(['_id', 'image', 'name']);
    expect((await search('880170')).body.data).toEqual([]);
    expect((await search('.*')).status).toBe(400);
  });
});

describe('HTTP basics', () => {
  it('sets security headers and limits CORS to known origins', async () => {
    const good = await api.get('/').set('Origin', 'http://localhost:3000');
    expect(good.headers['access-control-allow-origin']).toBe(
      'http://localhost:3000',
    );
    expect(good.headers['x-content-type-options']).toBe('nosniff');
    expect(good.headers['x-powered-by']).toBeUndefined();
    const bad = await api.get('/').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers 400 for malformed JSON and 404 for unknown routes', async () => {
    const malformed = await api
      .post('/api/v1/auth/login')
      .type('json')
      .send('{bad');
    expect(malformed.status).toBe(400);
    expect((await api.get('/nope')).status).toBe(404);
  });
});
