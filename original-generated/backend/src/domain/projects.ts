import type { ProjectCompositionConsistencyAggregate } from "./composition";

export interface PersonalProjectEntity {
  projectId: string;
  ownerAccountId: string;
  name: string;
  currentRevisionId: string;
  modifiedAtUtc: string;
}

export interface PortableProjectPackageEntity {
  packageId: string;
  ownerAccountId: string;
  revisionId: string;
  suggestedFilename: string;
  storageObjectId: string;
}

export interface ImmutableProjectRevisionEntity {
  revisionId: string;
  projectId: string;
  revisionNumber: number;
  createdAtUtc: string;
  composition: ProjectCompositionConsistencyAggregate;
  sourceIds: string[];
}

export interface PersonalReusableProjectTemplateEntity {
  templateId: string;
  ownerAccountId: string;
  name: string;
  composition: ProjectCompositionConsistencyAggregate;
  sourceIds: string[];
}
