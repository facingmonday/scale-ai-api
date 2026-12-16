export interface ClassroomTemplate {
  payload?: { startingCapital: number };
  _id: string;
  key?: string;
  label: string;
  description?: string;
  version?: number;
  isActive?: boolean;
  sourceTemplateId?: string | null;
  variablesCount?: number;
}

