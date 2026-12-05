import { AuditLog } from '../../src/security';
import { runSecurityAndRiskFailureLab } from '../../src/simulation';

describe('Security & Risk Failure Lab', () => {
  test('executes all real backend failure-injection checks cleanly with valid audit chain', () => {
    const auditLog = new AuditLog('failure-lab-test-hmac-key-0123456789abcdef');
    const report = runSecurityAndRiskFailureLab(auditLog, 'lab-test-run');

    expect(report.totalCases).toBe(11);
    expect(report.passedCases).toBe(11);
    expect(report.failedCases).toBe(0);
    expect(report.auditChainValid).toBe(true);
    expect(report.cases.every((c) => c.passed && c.stateConsistent)).toBe(true);
  });
});
