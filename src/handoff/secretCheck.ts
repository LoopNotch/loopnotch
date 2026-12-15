/* SPDX-License-Identifier: MPL-2.0 */
import type { Locale } from '../i18n/index';
import type { SecretCategory, SecretCheckResult, SecretFinding } from './types';

interface SecretPatternRule {
  category: SecretCategory;
  labelRu: string;
  labelEn: string;
  regex: RegExp;
}

const SECRET_RULES: readonly SecretPatternRule[] = [
  {
    category: 'api_key',
    labelRu: 'Возможные API-ключи или токены сервисов',
    labelEn: 'Possible API keys or service tokens',
    regex:
      /\b(?:sk-proj-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:pk|sk)_live_[A-Za-z0-9]{16,})\b/g,
  },
  {
    category: 'jwt_token',
    labelRu: 'Возможные JWT-токены',
    labelEn: 'Possible JWT tokens',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  {
    category: 'bearer_token',
    labelRu: 'Заголовки или токены Bearer/Basic',
    labelEn: 'Bearer/Basic authorization headers or tokens',
    regex:
      /(?:Authorization\s*:\s*(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,})/gi,
  },
  {
    category: 'private_key',
    labelRu: 'Приватные ключи PEM',
    labelEn: 'PEM private keys',
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    category: 'connection_string',
    labelRu: 'Строки подключения с учётными данными',
    labelEn: 'Connection strings with embedded credentials',
    regex:
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|https?):\/\/[^:\s/@'"]+:[^@\s/'"]+@[^\s'"]+/gi,
  },
  {
    category: 'sensitive_assignment',
    labelRu: 'Присваивания переменных с ключами или паролями',
    labelEn: 'Variable assignments containing keys or passwords',
    regex:
      /\b[A-Za-z0-9_]*(?:API_?KEY|ACCESS_?KEY|SECRET_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD)\s*=\s*(?:"[^"\r\n]{4,}"|'[^'\r\n]{4,}'|[^\s"'`;\r\n]{4,})/gi,
  },
];

export function detectSecrets(text: string, locale: Locale = 'ru'): SecretCheckResult {
  const findings: SecretFinding[] = [];
  let totalMatches = 0;

  if (!text) {
    return {
      hasFindings: false,
      totalMatches: 0,
      findings: [],
    };
  }

  for (const rule of SECRET_RULES) {
    const flags = rule.regex.flags.includes('g') ? rule.regex.flags : `${rule.regex.flags}g`;
    const re = new RegExp(rule.regex.source, flags);
    const matches = text.match(re);
    const count = matches ? matches.length : 0;
    if (count > 0) {
      findings.push({
        category: rule.category,
        label: locale === 'en' ? rule.labelEn : rule.labelRu,
        count,
      });
      totalMatches += count;
    }
  }

  return {
    hasFindings: findings.length > 0,
    totalMatches,
    findings,
  };
}
