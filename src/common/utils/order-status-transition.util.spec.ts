import { OrderStatus } from '../enums/order-status.enum';
import { UserRole } from '../enums/roles.enum';
import {
  allowedManualOrderStatuses,
  canManuallyTransitionOrderStatus,
} from './order-status-transition.util';

describe('order-status-transition util', () => {
  describe('DELIVERED -> CLOSED', () => {
    it('autorisé pour ADMIN', () => {
      expect(
        canManuallyTransitionOrderStatus(OrderStatus.DELIVERED, OrderStatus.CLOSED, UserRole.ADMIN),
      ).toBe(true);
    });

    it.each([UserRole.MANAGER, UserRole.EMPLOYEE, UserRole.CLIENT, UserRole.DRIVER])(
      'refusé pour %s (clôture réservée à ADMIN)',
      (role) => {
        expect(
          canManuallyTransitionOrderStatus(OrderStatus.DELIVERED, OrderStatus.CLOSED, role),
        ).toBe(false);
      },
    );

    it('allowedManualOrderStatuses expose CLOSED uniquement pour ADMIN', () => {
      expect(allowedManualOrderStatuses(OrderStatus.DELIVERED, UserRole.ADMIN)).toEqual([
        OrderStatus.CLOSED,
      ]);
      expect(allowedManualOrderStatuses(OrderStatus.DELIVERED, UserRole.MANAGER)).toEqual([]);
    });
  });

  describe('transitions inchangées', () => {
    it('ASSIGNED -> DELIVERED reste ouvert à ADMIN et MANAGER', () => {
      expect(
        canManuallyTransitionOrderStatus(OrderStatus.ASSIGNED, OrderStatus.DELIVERED, UserRole.ADMIN),
      ).toBe(true);
      expect(
        canManuallyTransitionOrderStatus(OrderStatus.ASSIGNED, OrderStatus.DELIVERED, UserRole.MANAGER),
      ).toBe(true);
    });

    it('PAID -> CONFIRMED reste ouvert au personnel sans rôle admin', () => {
      expect(
        canManuallyTransitionOrderStatus(OrderStatus.PAID, OrderStatus.CONFIRMED, UserRole.EMPLOYEE),
      ).toBe(true);
    });

    it('CLOSED depuis un statut non livré reste refusé', () => {
      expect(
        canManuallyTransitionOrderStatus(OrderStatus.PREPARING, OrderStatus.CLOSED, UserRole.ADMIN),
      ).toBe(false);
    });
  });
});
