import { createServer, type Server } from "node:http";

const PATIENT = {
  resourceType: "Patient",
  id: "demo-patient-mary-001",
  name: [{ family: "Hopkins", given: ["Mary", "L"] }],
  birthDate: "1972-04-18",
  telecom: [{ system: "phone", value: "555-0142" }],
  address: [{ line: ["12 Oak Lane"], city: "Boston", postalCode: "02118" }],
  communication: [{ language: { text: "en" }, preferred: true }],
  identifier: [{ system: "MRN", value: "MRN-44871" }],
};

const HYPERTENSION = {
  resourceType: "Condition",
  id: "cond-hypertension-1",
  clinicalStatus: { coding: [{ code: "active" }] },
  code: {
    coding: [
      {
        system: "http://snomed.info/sct",
        code: "38341003",
        display: "Hypertensive disorder",
      },
    ],
  },
  subject: { reference: "Patient/demo-patient-mary-001", display: "Mary Hopkins" },
  recorder: { display: "Dr. Yuan" },
  note: [{ text: "Stable on lisinopril" }],
};

const DEPRESSION = {
  resourceType: "Condition",
  id: "cond-depression-1",
  clinicalStatus: { coding: [{ code: "active" }] },
  code: {
    coding: [
      {
        system: "http://hl7.org/fhir/sid/icd-10",
        code: "F32",
        display: "Major depressive disorder",
      },
    ],
  },
  subject: { reference: "Patient/demo-patient-mary-001", display: "Mary Hopkins" },
  recorder: { display: "Dr. Yuan" },
  note: [{ text: "Patient declined SSRI; CBT referral made" }],
};

export function startFhirStub(): Promise<{
  url: string;
  close: () => Promise<void>;
  server: Server;
}> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/Patient/demo-patient-mary-001")) {
        res.end(JSON.stringify(PATIENT));
        return;
      }
      if (req.url?.startsWith("/Patient?")) {
        res.end(
          JSON.stringify({
            resourceType: "Bundle",
            entry: [{ resource: PATIENT }],
          }),
        );
        return;
      }
      if (req.url?.startsWith("/Condition?patient=demo-patient-mary-001")) {
        res.end(
          JSON.stringify({
            resourceType: "Bundle",
            entry: [{ resource: HYPERTENSION }, { resource: DEPRESSION }],
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ resourceType: "OperationOutcome" }));
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((r) => {
            server.close(() => r());
          }),
        server,
      });
    });
  });
}
