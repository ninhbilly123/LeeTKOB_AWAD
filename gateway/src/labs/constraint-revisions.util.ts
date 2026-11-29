import { HttpStatus } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { problemException } from '../common/http-problems';
import { pointsToCentipoints } from '../persistence/mappers';
import {
  ConstraintRevisionRecord,
  LabConstraint,
  LabConstraintCheckType,
} from '../submissions/submissions.types';
import { deriveConstraintMetadataFromText } from './constraint-metadata.util';

export interface ConstraintRevisionPlan {
  nextConstraints: LabConstraint[];
  revisions: ConstraintRevisionRecord[];
  deletedConstraintIds: string[];
  deletedConstraintCodes: string[];
  modifiedConstraintIds: string[];
  modifiedConstraintCodes: string[];
  changed: boolean;
}

function canonicalCheckType(
  raw: LabConstraintCheckType | undefined,
  text: string,
  banPatterns?: string[],
): 'HARD_RULE' | 'LLM' {
  if (raw === 'HARD_RULE') return 'HARD_RULE';
  if (raw === 'LLM' || raw === 'SEMANTIC_LLM') return 'LLM';
  if (banPatterns && banPatterns.length > 0) return 'HARD_RULE';
  return deriveConstraintMetadataFromText(text).checkType;
}

function canonicalBanPatterns(
  checkType: 'HARD_RULE' | 'LLM',
  text: string,
  rawPatterns?: string[],
): string[] {
  if (checkType !== 'HARD_RULE') return [];
  const cleaned = (rawPatterns ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
  if (cleaned.length > 0) return cleaned;
  return deriveConstraintMetadataFromText(text).banPatterns;
}

function sameStringArray(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function computeConstraintRevisionPlan(params: {
  labId: string;
  existingConstraints: ReadonlyArray<LabConstraint>;
  incomingConstraints: ReadonlyArray<LabConstraint>;
  isPostOpen: boolean;
  isPublished: boolean;
  actorId: string;
  reason: string | null;
  nowIso: string;
  idForNewConstraint: (code: string) => string;
}): ConstraintRevisionPlan {
  if (params.isPublished) {
    throw problemException(
      HttpStatus.CONFLICT,
      'Cannot modify lab constraints after grades have been published (FAQ-07).',
      'lab-already-published',
    );
  }

  const existingList = params.existingConstraints.map((c) => {
    const code = (c.code ?? c.id).trim();
    const checkType = canonicalCheckType(c.checkType, c.text, c.banPatterns);
    const banPatterns = canonicalBanPatterns(checkType, c.text, c.banPatterns);
    return {
      ...c,
      code,
      checkType,
      banPatterns,
      text: c.text.trim(),
    };
  });

  const matchedExistingIds = new Set<string>();
  const nextConstraints: LabConstraint[] = [];
  const revisions: ConstraintRevisionRecord[] = [];
  const modifiedConstraintIds: string[] = [];
  const modifiedConstraintCodes: string[] = [];
  let orderChanged = false;

  params.incomingConstraints.forEach((raw, idx) => {
    const code = (raw.code ?? raw.id).trim();
    const text = raw.text.trim();
    const checkType = canonicalCheckType(raw.checkType, text, raw.banPatterns);
    const banPatterns = canonicalBanPatterns(checkType, text, raw.banPatterns);

    const matched =
      existingList.find(
        (ex) => !matchedExistingIds.has(ex.id) && Boolean(raw.id) && ex.id === raw.id.trim(),
      ) ?? existingList.find((ex) => !matchedExistingIds.has(ex.id) && ex.code === code);

    if (!matched) {
      if (params.isPostOpen) {
        throw problemException(
          HttpStatus.CONFLICT,
          `Cannot add new constraint '${code}' after the lab has opened for submissions (FAQ-07).`,
          'constraint-add-forbidden-after-open',
        );
      }
      const newId = params.idForNewConstraint(code);
      nextConstraints.push({
        id: newId,
        code,
        checkType,
        text,
        banPatterns,
        deduction: raw.deduction,
      });
      revisions.push({
        id: `crev_${randomUUID()}`,
        labId: params.labId,
        constraintId: newId,
        constraintCode: code,
        action: 'CREATE',
        isPostOpen: false,
        previousText: '',
        newText: text,
        previousDeduction: 0,
        newDeduction: raw.deduction,
        changedBy: params.actorId,
        reason: params.reason,
        createdAt: params.nowIso,
      });
      return;
    }

    matchedExistingIds.add(matched.id);
    const prevCp = pointsToCentipoints(matched.deduction);
    const nextCp = pointsToCentipoints(raw.deduction);
    if (params.isPostOpen && nextCp > prevCp) {
      throw problemException(
        HttpStatus.CONFLICT,
        `Cannot increase deduction for constraint '${matched.code}' from ${matched.deduction} to ${raw.deduction} after the lab has opened (FAQ-07).`,
        'constraint-deduction-increase-forbidden',
      );
    }

    const originalIdx = existingList.findIndex((ex) => ex.id === matched.id);
    if (originalIdx !== idx) {
      orderChanged = true;
    }

    const updatedConstraint: LabConstraint = {
      id: matched.id,
      code,
      checkType,
      text,
      banPatterns,
      deduction: raw.deduction,
    };
    nextConstraints.push(updatedConstraint);

    const isModified =
      matched.code !== code ||
      matched.text !== text ||
      prevCp !== nextCp ||
      matched.checkType !== checkType ||
      !sameStringArray(matched.banPatterns, banPatterns);

    if (isModified) {
      modifiedConstraintIds.push(matched.id);
      modifiedConstraintCodes.push(code);
      revisions.push({
        id: `crev_${randomUUID()}`,
        labId: params.labId,
        constraintId: matched.id,
        constraintCode: code,
        action: 'UPDATE',
        isPostOpen: params.isPostOpen,
        previousText: matched.text,
        newText: text,
        previousDeduction: matched.deduction,
        newDeduction: raw.deduction,
        changedBy: params.actorId,
        reason: params.reason,
        createdAt: params.nowIso,
      });
    }
  });

  const deletedConstraintIds: string[] = [];
  const deletedConstraintCodes: string[] = [];
  for (const ex of existingList) {
    if (!matchedExistingIds.has(ex.id)) {
      deletedConstraintIds.push(ex.id);
      deletedConstraintCodes.push(ex.code);
      revisions.push({
        id: `crev_${randomUUID()}`,
        labId: params.labId,
        constraintId: ex.id,
        constraintCode: ex.code,
        action: 'DELETE',
        isPostOpen: params.isPostOpen,
        previousText: ex.text,
        newText: '',
        previousDeduction: ex.deduction,
        newDeduction: 0,
        changedBy: params.actorId,
        reason: params.reason,
        createdAt: params.nowIso,
      });
    }
  }

  return {
    nextConstraints,
    revisions,
    deletedConstraintIds,
    deletedConstraintCodes,
    modifiedConstraintIds,
    modifiedConstraintCodes,
    changed: revisions.length > 0 || orderChanged,
  };
}
