import {
  NOTIFICATION_ERROR_MAX_LENGTH,
  maskPersonalData,
  maskRecipient,
  resolveRetryDelayMinutes,
  sanitizeErrorMessage,
} from './notification-delivery.util';

describe('notification-delivery util', () => {
  describe('maskRecipient', () => {
    it('keeps only the first 2 and last 2 characters of a phone number', () => {
      const masked = maskRecipient('+237699123456');
      expect(masked.startsWith('+2')).toBe(true);
      expect(masked.endsWith('56')).toBe(true);
      expect(masked).not.toContain('699123');
      expect(masked).toHaveLength('+237699123456'.length);
    });

    it('masks an email address without revealing its local part', () => {
      const masked = maskRecipient('jean.dupont@example.com');
      expect(masked.startsWith('je')).toBe(true);
      expect(masked.endsWith('om')).toBe(true);
      expect(masked).not.toContain('dupont');
    });

    it('fully masks very short values and reports empty ones', () => {
      expect(maskRecipient('abcd')).toBe('****');
      expect(maskRecipient('')).toBe('[none]');
      expect(maskRecipient(undefined)).toBe('[none]');
    });
  });

  describe('maskPersonalData', () => {
    it('masks emails and phone numbers embedded in free text', () => {
      const text = 'Unable to deliver to +237699123456 for jean.dupont@example.com (status 550)';
      const masked = maskPersonalData(text);
      expect(masked).not.toContain('699123456');
      expect(masked).not.toContain('jean.dupont@example.com');
      expect(masked).toContain('(status 550)');
    });

    it('leaves short numbers such as amounts and order numbers untouched', () => {
      expect(maskPersonalData('Order ORD-42 amount 1500 XAF')).toBe('Order ORD-42 amount 1500 XAF');
    });
  });

  describe('sanitizeErrorMessage', () => {
    it('removes configured secrets and personal data', () => {
      const error = new Error('auth failed for noreply@example.com with super-secret-pass');
      const message = sanitizeErrorMessage(error, ['super-secret-pass']);
      expect(message).not.toContain('super-secret-pass');
      expect(message).not.toContain('noreply@example.com');
      expect(message).toContain('[redacted]');
    });

    it('truncates to 500 characters and never returns an empty string', () => {
      const long = sanitizeErrorMessage(new Error('x'.repeat(2000)));
      expect(long.length).toBeLessThanOrEqual(NOTIFICATION_ERROR_MAX_LENGTH);
      expect(long.endsWith('...')).toBe(true);
      expect(sanitizeErrorMessage(new Error('   '))).toBe('Unknown error');
    });

    it('accepts non-Error values', () => {
      expect(sanitizeErrorMessage('boom')).toBe('boom');
    });
  });

  describe('resolveRetryDelayMinutes', () => {
    it('defaults to 10 minutes when unset or invalid', () => {
      expect(resolveRetryDelayMinutes(undefined)).toBe(10);
      expect(resolveRetryDelayMinutes('')).toBe(10);
      expect(resolveRetryDelayMinutes('abc')).toBe(10);
    });

    it('parses valid values and enforces a minimum of 1 minute', () => {
      expect(resolveRetryDelayMinutes('25')).toBe(25);
      expect(resolveRetryDelayMinutes('0')).toBe(1);
      expect(resolveRetryDelayMinutes('-5')).toBe(1);
    });
  });
});
