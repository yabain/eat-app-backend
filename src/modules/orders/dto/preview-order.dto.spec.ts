import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { PreviewOrderDto, ORDER_MAX_ITEMS } from './preview-order.dto';

const RESTAURANT_ID = new Types.ObjectId().toHexString();
const ITEM_ID = new Types.ObjectId().toHexString();

function validPayload(overrides: Record<string, any> = {}) {
  return {
    restaurantId: RESTAURANT_ID,
    items: [{ menuItemId: ITEM_ID, quantity: 2 }],
    city: 'Douala',
    district: 'Akwa',
    details: 'Rue 123',
    ...overrides,
  };
}

async function errorsFor(payload: Record<string, any>) {
  // Même configuration que main.ts : ValidationPipe({ whitelist, transform }).
  const dto = plainToInstance(PreviewOrderDto, payload);
  return validate(dto, { whitelist: true });
}

describe('PreviewOrderDto — validation des entrées', () => {
  it('accepte un payload valide', async () => {
    expect(await errorsFor(validPayload())).toHaveLength(0);
  });

  it('rejette une commande sans article (items vide)', async () => {
    const errors = await errorsFor(validPayload({ items: [] }));
    expect(errors.map((e) => e.property)).toContain('items');
  });

  it(`rejette plus de ${ORDER_MAX_ITEMS} articles`, async () => {
    const items = Array.from({ length: ORDER_MAX_ITEMS + 1 }, () => ({ menuItemId: ITEM_ID, quantity: 1 }));
    const errors = await errorsFor(validPayload({ items }));
    expect(errors.map((e) => e.property)).toContain('items');
  });

  it('rejette un restaurantId qui n\'est pas un ObjectId', async () => {
    const errors = await errorsFor(validPayload({ restaurantId: 'not-an-id' }));
    expect(errors.map((e) => e.property)).toContain('restaurantId');
  });

  it('rejette un menuItemId qui n\'est pas un ObjectId', async () => {
    const errors = await errorsFor(validPayload({ items: [{ menuItemId: 'abc', quantity: 1 }] }));
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejette un accompanimentId qui n\'est pas un ObjectId', async () => {
    const errors = await errorsFor(
      validPayload({ items: [{ menuItemId: ITEM_ID, quantity: 1, accompanimentId: 'nope' }] }),
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejette des notes de plus de 500 caractères', async () => {
    const errors = await errorsFor(validPayload({ notes: 'x'.repeat(501) }));
    expect(errors.map((e) => e.property)).toContain('notes');
  });

  it('rejette une adresse (city/district/details) de plus de 200 caractères', async () => {
    const errors = await errorsFor(validPayload({ details: 'x'.repeat(201) }));
    expect(errors.map((e) => e.property)).toContain('details');
  });
});
