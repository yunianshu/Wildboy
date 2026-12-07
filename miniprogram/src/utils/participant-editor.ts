import { ParticipantInput } from "./models";

export type ParticipantForm = ParticipantInput & { boardingChoice?: number; priceOptionChoice?: number };

export interface ParticipantEditorInit {
  editing: boolean;
  session: number;
  person: ParticipantForm;
  identityRequired: boolean;
  boardingChoices: string[];
  priceOptionChoices: string[];
}
