import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserRole } from '../../common/enums/roles.enum';
import { BalancesService } from './balances.service';

describe('BalancesService — retraits sécurisés', () => {
  const driverId = new Types.ObjectId();
  const actor = { sub: String(driverId), email: 'driver@example.com', role: UserRole.DRIVER };

  let withdrawalModel: {
    create: jest.Mock;
    findOne: jest.Mock;
    findById: jest.Mock;
    find: jest.Mock;
    updateOne: jest.Mock;
    countDocuments: jest.Mock;
  };
  let userModel: { findById: jest.Mock };
  let connection: { startSession: jest.Mock };
  let session: { withTransaction: jest.Mock; endSession: jest.Mock };
  let service: BalancesService;
  let auditLogs: { record: jest.Mock };
  let transition: jest.SpyInstance;
  let callPayout: jest.SpyInstance;
  let recordDebit: jest.SpyInstance;

  function makeWithdrawal(overrides: Record<string, any> = {}): any {
    return {
      _id: new Types.ObjectId(),
      ownerType: 'user',
      userId: driverId,
      requestedBy: driverId,
      amount: 1000,
      phone: '670123456',
      accountBankCode: 'MTN',
      currency: 'XAF',
      status: 'pending',
      ...overrides,
    };
  }

  beforeEach(() => {
    withdrawalModel = {
      create: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
      find: jest.fn(),
      updateOne: jest.fn(),
      countDocuments: jest.fn().mockResolvedValue(0),
    };
    userModel = {
      findById: jest.fn().mockResolvedValue({
        firstName: 'Jean',
        lastName: 'Dupont',
        email: 'driver@example.com',
      }),
    };
    session = {
      withTransaction: jest.fn(async (fn: any) => fn(session)),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    connection = { startSession: jest.fn().mockResolvedValue(session) };
    auditLogs = { record: jest.fn() };

    service = new BalancesService(
      {} as any, // balanceModel
      {} as any, // transactionModel
      withdrawalModel as any,
      userModel as any,
      {} as any, // restaurantModel
      {} as any, // orderModel
      {} as any, // paymentModel
      connection as any,
      {} as any, // digikuntzProvider
      {} as any, // notifications
      {} as any, // cronLease
      auditLogs as any,
      {
        getActiveDecaissementMethods: jest.fn().mockResolvedValue(['ORANGEMONEY', 'MTN']),
        getPaymentLimits: jest.fn().mockResolvedValue({ encaissementMin: 100, encaissementMax: 500000, decaissementMin: 100, decaissementMax: 150000 }),
      } as any, // platformSettings
    );

    jest.spyOn(service as any, 'balanceFor').mockResolvedValue(10_000);
    jest.spyOn(service as any, 'refreshCachedBalance').mockResolvedValue(9_000);
    recordDebit = jest
      .spyOn(service as any, 'recordBalanceTransaction')
      .mockResolvedValue({ _id: new Types.ObjectId() });

    transition = jest
      .spyOn(service as any, 'transitionWithdrawalStatus')
      .mockImplementation(async (_id: string, status: string, _note?: string, _by?: string, fields?: any) => ({
        withdrawal: { ...makeWithdrawal(), status, ...(fields || {}) },
        balance: 9_000,
        refunded: status === 'failed',
      }));

    callPayout = jest
      .spyOn(service as any, 'callDigikuntzPayoutOutcome')
      .mockResolvedValue({
        kind: 'success',
        providerRef: 'PROV-1',
        transactionRef: 'TX-1',
        providerStatus: 'payout_pending',
        providerPayload: { status: 'payout_pending' },
      });

    withdrawalModel.create.mockImplementation(async (docs: any[]) =>
      docs.map((doc) => ({ ...doc, save: jest.fn() })),
    );

    // Par défaut : aucune clé existante et aucun doublon récent.
    withdrawalModel.findOne.mockImplementation((filter: any) => {
      if (filter?.idempotencyKey) return Promise.resolve(null);
      return { sort: jest.fn().mockResolvedValue(null) };
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('persiste le retrait et débite le solde AVANT l’appel provider', async () => {
    const order: string[] = [];
    withdrawalModel.create.mockImplementation(async (docs: any[]) => {
      order.push('db');
      return docs.map((doc) => ({ ...doc, save: jest.fn() }));
    });
    callPayout.mockImplementation(async () => {
      order.push('provider');
      return {
        kind: 'success',
        providerRef: 'PROV-1',
        transactionRef: 'TX-1',
        providerStatus: 'payout_pending',
        providerPayload: {},
      };
    });

    const result = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-1',
    });

    expect(order).toEqual(['db', 'provider']);
    expect(recordDebit).toHaveBeenCalledWith(
      expect.objectContaining({ amount: -1000, reason: 'withdrawal_request' }),
      session,
    );
    expect(transition).toHaveBeenCalledWith(
      expect.any(String),
      'pending',
      undefined,
      actor.sub,
      expect.objectContaining({ providerRef: 'PROV-1' }),
    );
    expect(result.withdrawal.status).toBe('pending');
  });

  it('rejoue un retrait existant avec la même clé sans rappeler le provider', async () => {
    const existing = makeWithdrawal({ status: 'pending', idempotencyKey: 'withdraw-1' });
    withdrawalModel.findOne.mockResolvedValueOnce(existing);

    const result: any = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-1',
    });

    expect(callPayout).not.toHaveBeenCalled();
    expect(withdrawalModel.create).not.toHaveBeenCalled();
    expect(recordDebit).not.toHaveBeenCalled();
    expect(result.idempotentReplay).toBe(true);
    expect(result.replayReason).toBe('idempotent_replay');
  });

  it('sans clé client, renvoie le retrait identique encore non résolu', async () => {
    const recent = makeWithdrawal({ status: 'gateway_unavailable' });
    withdrawalModel.findOne.mockImplementation((filter: any) => {
      if (filter?.idempotencyKey) return Promise.resolve(null);
      return { sort: jest.fn().mockResolvedValue(recent) };
    });

    const result: any = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
    });

    expect(callPayout).not.toHaveBeenCalled();
    expect(withdrawalModel.create).not.toHaveBeenCalled();
    expect(result.idempotentReplay).toBe(true);
    expect(result.replayReason).toBe('recent_duplicate');
  });

  it('génère une clé déterministe et refuse une clé réutilisée avec d’autres paramètres', async () => {
    await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
    });
    const createdDoc = withdrawalModel.create.mock.calls[0][0][0];
    expect(createdDoc.idempotencyKey).toMatch(/^svc:[0-9a-f]{64}$/);

    const existing = makeWithdrawal({
      idempotencyKey: 'withdraw-1',
      amount: 2000,
      phone: '670123456',
    });
    withdrawalModel.findOne.mockResolvedValueOnce(existing);

    await expect(
      service.createWithdrawal(actor, {
        amount: 1000,
        phone: '670123456',
        idempotencyKey: 'withdraw-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('un refus provider marque le retrait failed (refund) puis renvoie 400', async () => {
    callPayout.mockResolvedValue({
      kind: 'provider_error',
      providerMessage: 'Solde provider insuffisant',
      rawError: 'HTTP 400',
    });

    await expect(
      service.createWithdrawal(actor, {
        amount: 1000,
        phone: '670123456',
        idempotencyKey: 'withdraw-2',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Le débit et le remboursement compensatoire sont bien tracés.
    expect(recordDebit).toHaveBeenCalledTimes(1);
    expect(transition).toHaveBeenCalledWith(
      expect.any(String),
      'failed',
      'Solde provider insuffisant',
      actor.sub,
      expect.objectContaining({ providerStatus: 'payout_error' }),
      { notify: false },
    );
    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ status: 'failed' }),
        statusCode: 400,
      }),
    );
  });

  it('un gateway indisponible conserve le débit et laisse le cron reprendre', async () => {
    callPayout.mockResolvedValue({ kind: 'gateway_unavailable', rawError: 'timeout' });

    const result = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-3',
    });

    expect(result.withdrawal.status).toBe('gateway_unavailable');
    expect(transition).toHaveBeenCalledWith(
      expect.any(String),
      'gateway_unavailable',
      undefined,
      actor.sub,
      expect.objectContaining({
        lastGatewayRetryAt: expect.any(Date),
        gatewayUnavailableAttempts: 1,
      }),
    );
  });

  it('une course sur la clé renvoie le retrait gagnant au lieu d’un 500', async () => {
    const duplicate = makeWithdrawal({
      status: 'pending',
      idempotencyKey: 'withdraw-race',
    });
    withdrawalModel.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(duplicate);
    withdrawalModel.create.mockRejectedValueOnce({ code: 11000 });

    const result: any = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-race',
    });

    expect(result.idempotentReplay).toBe(true);
    expect(result.withdrawal).toBe(duplicate);
  });

  it('un 409 d’idempotence garde le retrait en attente sans remboursement', async () => {
    callPayout.mockResolvedValue({
      kind: 'idempotency_in_progress',
      rawError: 'Request with this Idempotency-Key is still in progress',
    });

    const result: any = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-409',
    });

    expect(result.withdrawal.status).toBe('gateway_unavailable');
    expect(transition).toHaveBeenCalledWith(
      expect.any(String),
      'gateway_unavailable',
      undefined,
      actor.sub,
      expect.objectContaining({
        providerStatus: 'idempotency_in_progress',
        nextGatewayRetryAt: expect.any(Date),
      }),
    );
    expect(
      transition.mock.calls.some(([, status]: any[]) => status === 'failed'),
    ).toBe(false);
  });

  it('un succès sans référence provider repasse en gateway_unavailable', async () => {
    callPayout.mockResolvedValue({
      kind: 'success',
      providerStatus: 'payout_pending',
      providerPayload: {},
    });

    const result: any = await service.createWithdrawal(actor, {
      amount: 1000,
      phone: '670123456',
      idempotencyKey: 'withdraw-no-ref',
    });

    expect(result.withdrawal.status).toBe('gateway_unavailable');
    expect(transition).toHaveBeenCalledWith(
      expect.any(String),
      'gateway_unavailable',
      undefined,
      actor.sub,
      expect.objectContaining({ providerStatus: 'missing_provider_reference' }),
    );
  });

  it('une transition ignorée renvoie 409 et n’audite pas comme appliquée', async () => {
    const admin = {
      sub: String(driverId),
      email: 'admin@example.com',
      role: UserRole.ADMIN,
    };
    withdrawalModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ status: 'paid' }),
    });
    transition.mockResolvedValueOnce({
      ignored: true,
      withdrawal: { status: 'paid' },
      refunded: false,
    });

    await expect(
      service.updateWithdrawalStatus(
        String(new Types.ObjectId()),
        { status: 'failed' } as any,
        admin,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(auditLogs.record).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          applied: false,
          requested: 'failed',
          effective: 'paid',
        }),
        statusCode: 409,
      }),
    );
  });

  it('le cron exclut les lignes clôturées et respecte le backoff', async () => {
    (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
    const limit = jest.fn().mockResolvedValue([]);
    const sort = jest.fn().mockReturnValue({ limit });
    withdrawalModel.find.mockReturnValue({ sort });

    await service.retryGatewayUnavailableWithdrawals();

    expect(withdrawalModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'gateway_unavailable',
        providerStatus: { $nin: ['manual_reconciliation_required'] },
        $or: [
          { nextGatewayRetryAt: null },
          { nextGatewayRetryAt: { $lte: expect.any(Date) } },
        ],
      }),
    );
    expect(sort).toHaveBeenCalledWith({
      nextGatewayRetryAt: 1,
      gatewayUnavailableSince: 1,
    });
  });

  it('au TTL 24 h, vérifie le provider avant de clôturer', async () => {
    (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
    const stale = makeWithdrawal({
      status: 'gateway_unavailable',
      transactionRef: 'TX-OLD',
      gatewayUnavailableSince: new Date(Date.now() - 25 * 60 * 60 * 1000),
      gatewayUnavailableAttempts: 3,
      lastGatewayRetryAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    withdrawalModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([stale]),
      }),
    });
    jest.spyOn(service as any, 'fetchProviderWithdrawalStatus').mockResolvedValue({
      id: 'PROV-OLD',
      status: 'payout_pending',
      data: { transactionRef: 'TX-OLD' },
    });

    await service.retryGatewayUnavailableWithdrawals();

    expect(transition).toHaveBeenCalledWith(
      String(stale._id),
      'pending',
      undefined,
      undefined,
      expect.objectContaining({ providerStatus: 'payout_pending' }),
    );
  });

  it('au TTL 24 h sans confirmation provider, arrête les retries et exige une réconciliation', async () => {
    (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
    const stale = makeWithdrawal({
      status: 'gateway_unavailable',
      gatewayUnavailableSince: new Date(Date.now() - 25 * 60 * 60 * 1000),
      gatewayUnavailableAttempts: 3,
      lastGatewayRetryAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    withdrawalModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([stale]),
      }),
    });
    jest.spyOn(service as any, 'fetchProviderWithdrawalStatus').mockResolvedValue(null);
    const notify = jest
      .spyOn(service as any, 'notifyWithdrawalReconciliationRequired')
      .mockResolvedValue(undefined);

    await service.retryGatewayUnavailableWithdrawals();

    expect(transition).toHaveBeenCalledWith(
      String(stale._id),
      'gateway_unavailable',
      undefined,
      undefined,
      expect.objectContaining({
        providerStatus: 'manual_reconciliation_required',
        nextGatewayRetryAt: null,
      }),
    );
    expect(notify).toHaveBeenCalledWith(stale, 'idempotency_ttl_expired');
  });

  it('liste les retraits à réconcilier (providerStatus + lateProviderSuccessAt)', async () => {
    const limit = jest.fn().mockResolvedValue([]);
    const skip = jest.fn().mockReturnValue({ limit });
    const sort = jest.fn().mockReturnValue({ skip });
    withdrawalModel.find.mockReturnValue({ sort });
    withdrawalModel.countDocuments.mockResolvedValue(0);

    await service.listWithdrawalsForReconciliation(1, 10);

    expect(withdrawalModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([
          expect.objectContaining({ status: 'gateway_unavailable' }),
          { lateProviderSuccessAt: { $ne: null } },
        ]),
      }),
    );
    expect(sort).toHaveBeenCalledWith({ updatedAt: 1 });
  });

  it('au timeout, un payout finalement accepté est résolu au lieu d’être remboursé', async () => {
    (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
    const stale = makeWithdrawal({
      status: 'gateway_unavailable',
      transactionRef: 'TX-1',
      gatewayUnavailableSince: new Date(Date.now() - 2 * 60 * 60 * 1000),
      gatewayUnavailableAttempts: 3,
      lastGatewayRetryAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    withdrawalModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([stale]),
      }),
    });
    const remote = {
      id: 'PROV-1',
      status: 'payout_pending',
      data: { transactionRef: 'TX-1' },
    };
    jest.spyOn(service as any, 'fetchProviderWithdrawalStatus').mockResolvedValue(remote);

    await service.retryGatewayUnavailableWithdrawals();

    expect(transition).toHaveBeenCalledWith(
      String(stale._id),
      'pending',
      undefined,
      undefined,
      expect.objectContaining({ providerStatus: 'payout_pending' }),
    );
  });

  it('au timeout sans confirmation provider, les fonds restent retenus (aucun remboursement à l’aveugle)', async () => {
    (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
    const stale = makeWithdrawal({
      status: 'gateway_unavailable',
      gatewayUnavailableSince: new Date(Date.now() - 2 * 60 * 60 * 1000),
      gatewayUnavailableAttempts: 3,
      lastGatewayRetryAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });
    withdrawalModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue([stale]),
      }),
    });
    jest.spyOn(service as any, 'fetchProviderWithdrawalStatus').mockResolvedValue(null);
    const notify = jest
      .spyOn(service as any, 'notifyWithdrawalReconciliationRequired')
      .mockResolvedValue(undefined);

    await service.retryGatewayUnavailableWithdrawals();

    expect(transition).toHaveBeenCalledWith(
      String(stale._id),
      'gateway_unavailable',
      undefined,
      undefined,
      expect.objectContaining({ providerStatus: 'unverified_timeout' }),
    );
    expect(notify).toHaveBeenCalledWith(stale, 'unverified_timeout');
    const failedTransition = transition.mock.calls.find(
      ([, status]: any[]) => status === 'failed',
    );
    expect(failedTransition).toBeUndefined();
  });

  it('un succès provider tardif après échec est signalé sans double transition', async () => {
    // Ce test exerce la vraie transition, pas le spy utilisé par les autres cas.
    transition.mockRestore();
    const notify = jest
      .spyOn(service as any, 'notifyWithdrawalReconciliationRequired')
      .mockResolvedValue(undefined);
    const failed = makeWithdrawal({
      status: 'failed',
      providerStatus: 'payout_error',
      lateProviderSuccessAt: null,
      save: jest.fn().mockResolvedValue(undefined),
    });
    withdrawalModel.findById.mockReturnValue({
      session: jest.fn().mockResolvedValue(failed),
    });

    const result = await (service as any).transitionWithdrawalStatus(
      String(failed._id),
      'paid',
      undefined,
      undefined,
      { providerStatus: 'payout_success', providerRef: 'PROV-1' },
    );

    expect(result.lateSuccess).toBe(true);
    expect(failed.status).toBe('failed');
    expect(failed.lateProviderSuccessAt).toBeInstanceOf(Date);
    expect(failed.save).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(failed, 'late_provider_success');
  });

  it('n’alerte pas une seconde fois un succès tardif déjà signalé', async () => {
    transition.mockRestore();
    const notify = jest
      .spyOn(service as any, 'notifyWithdrawalReconciliationRequired')
      .mockResolvedValue(undefined);
    const failed = makeWithdrawal({
      status: 'failed',
      lateProviderSuccessAt: new Date(),
      save: jest.fn().mockResolvedValue(undefined),
    });
    withdrawalModel.findById.mockReturnValue({
      session: jest.fn().mockResolvedValue(failed),
    });

    const result = await (service as any).transitionWithdrawalStatus(
      String(failed._id),
      'paid',
      undefined,
      undefined,
      { providerStatus: 'payout_success' },
    );

    expect(result.lateSuccess).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  it('refuse le retrait si le moyen de décaissement est désactivé dans les paramètres', async () => {
    (service as any).platformSettings.getActiveDecaissementMethods = jest.fn().mockResolvedValue(['ORANGEMONEY']);

    await expect(
      service.createWithdrawal(actor, { amount: 1000, phone: '670123456', idempotencyKey: 'withdraw-off' }),
    ).rejects.toThrow('momentanément indisponible');

    expect(withdrawalModel.create).not.toHaveBeenCalled();
    expect(recordDebit).not.toHaveBeenCalled();
    expect(callPayout).not.toHaveBeenCalled();
  });

  describe('bornes de décaissement (payment.limits)', () => {
    const LIMITS = { encaissementMin: 100, encaissementMax: 500000, decaissementMin: 100, decaissementMax: 150000 };
    const RANGE_MESSAGE = 'Le montant du retrait doit être compris entre 100 et 150000 XAF.';

    function useLimits(overrides: Record<string, number>) {
      const getLimits = jest.fn().mockResolvedValue({ ...LIMITS, ...overrides });
      (service as any).platformSettings.getPaymentLimits = getLimits;
      return getLimits;
    }

    it('refuse un montant inférieur au minimum : aucun débit, aucun retrait créé, pas d’appel provider', async () => {
      useLimits({});

      const error = await service
        .createWithdrawal(actor, { amount: 99, phone: '670123456', idempotencyKey: 'withdraw-below' })
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RANGE_MESSAGE);
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('refuse un montant supérieur au maximum : aucun débit, aucun retrait créé', async () => {
      useLimits({});
      jest.spyOn(service as any, 'balanceFor').mockResolvedValue(1_000_000);

      const error = await service
        .createWithdrawal(actor, { amount: 150_001, phone: '670123456', idempotencyKey: 'withdraw-above' })
        .catch((e) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toBe(RANGE_MESSAGE);
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('accepte les bornes incluses (min et max) et un montant intermédiaire', async () => {
      useLimits({});
      jest.spyOn(service as any, 'balanceFor').mockResolvedValue(1_000_000);

      await service.createWithdrawal(actor, { amount: 100, phone: '670123456', idempotencyKey: 'withdraw-min' });
      await service.createWithdrawal(actor, { amount: 150_000, phone: '670123456', idempotencyKey: 'withdraw-max' });
      await service.createWithdrawal(actor, { amount: 1000, phone: '670123456', idempotencyKey: 'withdraw-mid' });

      expect(withdrawalModel.create).toHaveBeenCalledTimes(3);
      expect(callPayout).toHaveBeenCalledTimes(3);
    });

    it('applique les bornes configurées en base (lecture à chaque retrait)', async () => {
      const getLimits = useLimits({ decaissementMin: 2000, decaissementMax: 5000 });

      await expect(
        service.createWithdrawal(actor, { amount: 1000, phone: '670123456', idempotencyKey: 'withdraw-cfg' }),
      ).rejects.toThrow('Le montant du retrait doit être compris entre 2000 et 5000 XAF.');

      expect(getLimits).toHaveBeenCalled();
      expect(withdrawalModel.create).not.toHaveBeenCalled();
    });

    it('un rejeu avec la même clé renvoie le retrait existant même si son montant est hors bornes', async () => {
      useLimits({ decaissementMin: 2000, decaissementMax: 5000 });
      const existing = makeWithdrawal({ amount: 1000, status: 'pending', idempotencyKey: 'withdraw-replay-range' });
      withdrawalModel.findOne.mockResolvedValueOnce(existing);

      const result: any = await service.createWithdrawal(actor, {
        amount: 1000,
        phone: '670123456',
        idempotencyKey: 'withdraw-replay-range',
      });

      expect(result.idempotentReplay).toBe(true);
      expect(result.withdrawal).toBe(existing);
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('un doublon récent sans clé est rejoué même si son montant est hors bornes', async () => {
      useLimits({ decaissementMin: 2000, decaissementMax: 5000 });
      const recent = makeWithdrawal({ amount: 1000, status: 'pending' });
      withdrawalModel.findOne.mockImplementation((filter: any) => {
        if (filter?.idempotencyKey) return Promise.resolve(null);
        return { sort: jest.fn().mockResolvedValue(recent) };
      });

      const result: any = await service.createWithdrawal(actor, { amount: 1000, phone: '670123456' });

      expect(result.replayReason).toBe('recent_duplicate');
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('un retry de gateway_unavailable n’est pas soumis aux bornes (fonds déjà débités)', async () => {
      const getLimits = useLimits({ decaissementMax: 500 });
      (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
      const stale = makeWithdrawal({
        status: 'gateway_unavailable',
        providerStatus: 'gateway_unavailable',
        gatewayUnavailableSince: new Date(Date.now() - 5 * 60 * 1000),
        gatewayUnavailableAttempts: 1,
        lastGatewayRetryAt: new Date(Date.now() - 5 * 60 * 1000),
        nextGatewayRetryAt: null,
      });
      withdrawalModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([stale]),
        }),
      });
      withdrawalModel.findById.mockResolvedValue(stale);

      await service.retryGatewayUnavailableWithdrawals();

      expect(callPayout).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000 }));
      expect(getLimits).not.toHaveBeenCalled();
    });
  });

  describe('décaissement désactivé (toggle) vs rejeux et retries', () => {
    it('rejoue un retrait existant avec la même clé même si le toggle est désactivé', async () => {
      (service as any).platformSettings.getActiveDecaissementMethods = jest.fn().mockResolvedValue([]);
      const existing = makeWithdrawal({ status: 'pending', idempotencyKey: 'withdraw-replay-off' });
      withdrawalModel.findOne.mockResolvedValueOnce(existing);

      const result: any = await service.createWithdrawal(actor, {
        amount: 1000,
        phone: '670123456',
        idempotencyKey: 'withdraw-replay-off',
      });

      expect(result.idempotentReplay).toBe(true);
      expect(result.replayReason).toBe('idempotent_replay');
      expect(result.withdrawal).toBe(existing);
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('rejoue un doublon récent sans clé même si le toggle est désactivé', async () => {
      (service as any).platformSettings.getActiveDecaissementMethods = jest.fn().mockResolvedValue([]);
      const recent = makeWithdrawal({ status: 'pending' });
      withdrawalModel.findOne.mockImplementation((filter: any) => {
        if (filter?.idempotencyKey) return Promise.resolve(null);
        return { sort: jest.fn().mockResolvedValue(recent) };
      });

      const result: any = await service.createWithdrawal(actor, { amount: 1000, phone: '670123456' });

      expect(result.replayReason).toBe('recent_duplicate');
      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
    });

    it('refuse un NOUVEAU retrait quand le moyen est désactivé (aucun débit)', async () => {
      (service as any).platformSettings.getActiveDecaissementMethods = jest.fn().mockResolvedValue([]);

      await expect(
        service.createWithdrawal(actor, { amount: 1000, phone: '670123456', idempotencyKey: 'withdraw-new-off' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(withdrawalModel.create).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
      expect(callPayout).not.toHaveBeenCalled();
    });

    it('un retry de gateway_unavailable s’exécute malgré le toggle désactivé', async () => {
      const getActive = jest.fn().mockResolvedValue([]);
      (service as any).platformSettings.getActiveDecaissementMethods = getActive;
      (service as any).cronLease = { acquire: jest.fn().mockResolvedValue(true) };
      const stale = makeWithdrawal({
        status: 'gateway_unavailable',
        providerStatus: 'gateway_unavailable',
        gatewayUnavailableSince: new Date(Date.now() - 5 * 60 * 1000),
        gatewayUnavailableAttempts: 1,
        lastGatewayRetryAt: new Date(Date.now() - 5 * 60 * 1000),
        nextGatewayRetryAt: null,
      });
      withdrawalModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([stale]),
        }),
      });
      withdrawalModel.findById.mockResolvedValue(stale);

      await service.retryGatewayUnavailableWithdrawals();

      expect(callPayout).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: String(stale._id), amount: 1000 }),
      );
      expect(transition).toHaveBeenCalledWith(
        String(stale._id),
        'pending',
        undefined,
        expect.anything(),
        expect.objectContaining({ providerRef: 'PROV-1' }),
      );
      // Le retry ne consulte même pas le toggle : il ne doit pas bloquer.
      expect(getActive).not.toHaveBeenCalled();
    });
  });

  describe('webhook DigiKuntz — le provider fait foi', () => {
    const WEBHOOK_SECRET = 'test-webhook-secret';
    let previousSecret: string | undefined;
    let digikuntzProvider: {
      getTransactionStatus: jest.Mock;
      getTransactionStatusByRef: jest.Mock;
      getPayoutStatus: jest.Mock;
    };

    beforeEach(() => {
      previousSecret = process.env.DIGIKUNTZ_WEBHOOK_SECRET;
      process.env.DIGIKUNTZ_WEBHOOK_SECRET = WEBHOOK_SECRET;
      digikuntzProvider = {
        getTransactionStatus: jest.fn().mockResolvedValue(null),
        getTransactionStatusByRef: jest.fn().mockResolvedValue(null),
        getPayoutStatus: jest.fn().mockResolvedValue(null),
      };
      (service as any).digikuntzProvider = digikuntzProvider;
      // Retrait local en attente, avec une référence provider locale.
      withdrawalModel.findById.mockResolvedValue(
        makeWithdrawal({
          status: 'pending',
          provider: 'digikuntz',
          providerRef: 'LOCAL-REF',
          transactionRef: 'TX-LOCAL',
        }),
      );
    });

    afterEach(() => {
      if (previousSecret === undefined) delete process.env.DIGIKUNTZ_WEBHOOK_SECRET;
      else process.env.DIGIKUNTZ_WEBHOOK_SECRET = previousSecret;
    });

    it('un payout_error forgé alors que le provider dit payout_success ne rembourse pas', async () => {
      digikuntzProvider.getTransactionStatusByRef.mockResolvedValue({
        id: 'LOCAL-REF',
        status: 'payout_success',
        data: { transactionRef: 'TX-LOCAL' },
      });

      await service.processDigikuntzWithdrawalWebhook(
        String(new Types.ObjectId()),
        { id: 'FORGED-ID', status: 'payout_error' },
        WEBHOOK_SECRET,
      );

      // Aucun remboursement : pas de transition vers failed, pas de ligne withdrawal_refund.
      expect(transition.mock.calls.some(([, status]: any[]) => status === 'failed')).toBe(false);
      expect(
        recordDebit.mock.calls.some(([payload]: any[]) => payload?.reason === 'withdrawal_refund'),
      ).toBe(false);
      // La transition suit le provider (paid), et le providerRef local est conservé.
      expect(transition).toHaveBeenCalledWith(
        expect.any(String),
        'paid',
        undefined,
        undefined,
        expect.objectContaining({ providerRef: 'LOCAL-REF', providerStatus: 'payout_success' }),
      );
    });

    it('un payout_error confirmé par le provider déclenche la transition failed (remboursement)', async () => {
      digikuntzProvider.getTransactionStatusByRef.mockResolvedValue({
        id: 'LOCAL-REF',
        status: 'payout_error',
        data: { transactionRef: 'TX-LOCAL' },
      });

      await service.processDigikuntzWithdrawalWebhook(
        String(new Types.ObjectId()),
        { id: 'LOCAL-REF', status: 'payout_error' },
        WEBHOOK_SECRET,
      );

      expect(transition).toHaveBeenCalledWith(
        expect.any(String),
        'failed',
        undefined,
        undefined,
        expect.objectContaining({ providerRef: 'LOCAL-REF', providerStatus: 'payout_error' }),
      );
    });

    it('ne modifie pas le providerRef local à partir du payload', async () => {
      digikuntzProvider.getTransactionStatusByRef.mockResolvedValue({
        id: 'LOCAL-REF',
        status: 'payout_pending',
        data: { transactionRef: 'TX-LOCAL' },
      });

      await service.processDigikuntzWithdrawalWebhook(
        String(new Types.ObjectId()),
        { id: 'FORGED-ID', status: 'payout_pending' },
        WEBHOOK_SECRET,
      );

      const fields = transition.mock.calls[0][4];
      expect(fields.providerRef).toBe('LOCAL-REF');
      expect(fields.providerRef).not.toBe('FORGED-ID');
    });

    it('provider injoignable : aucune transition, réponse non engageante (applied: false)', async () => {
      digikuntzProvider.getTransactionStatusByRef.mockRejectedValue(new Error('ECONNRESET'));
      digikuntzProvider.getTransactionStatus.mockRejectedValue(new Error('ECONNRESET'));
      digikuntzProvider.getPayoutStatus.mockRejectedValue(new Error('ECONNRESET'));

      const result: any = await service.processDigikuntzWithdrawalWebhook(
        String(new Types.ObjectId()),
        { id: 'LOCAL-REF', status: 'payout_error' },
        WEBHOOK_SECRET,
      );

      expect(result).toEqual({ accepted: true, applied: false, reason: 'provider_unverified' });
      expect(transition).not.toHaveBeenCalled();
      expect(recordDebit).not.toHaveBeenCalled();
    });

    it('provider qui ne répond pas de statut exploitable : aucune transition', async () => {
      digikuntzProvider.getTransactionStatusByRef.mockResolvedValue({
        id: 'LOCAL-REF',
        status: 'unknown_status',
        data: {},
      });

      const result: any = await service.processDigikuntzWithdrawalWebhook(
        String(new Types.ObjectId()),
        { id: 'LOCAL-REF', status: 'payout_error' },
        WEBHOOK_SECRET,
      );

      expect(result.applied).toBe(false);
      expect(transition).not.toHaveBeenCalled();
    });

    it('rejette un token webhook invalide avant tout accès aux données', async () => {
      await expect(
        service.processDigikuntzWithdrawalWebhook(
          String(new Types.ObjectId()),
          { id: 'LOCAL-REF', status: 'payout_error' },
          'wrong-token',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(withdrawalModel.findById).not.toHaveBeenCalled();
      expect(digikuntzProvider.getTransactionStatusByRef).not.toHaveBeenCalled();
      expect(transition).not.toHaveBeenCalled();
    });
  });
});