-- 0168_pharma_taxonomy_v2.sql — replace the whole PHARMA category tree with the final pharma taxonomy
-- (pharma_atomic_taxonomy_v2.xlsx: 22 roots / 143 leaves, with the GST category +
-- rate of every leaf) and re-map every PHARMA listing and store onto it.
--
-- GENERATED — do not hand-edit. Regenerate with:
--   node scripts/gen-pharma-taxonomy-migration.mjs
--
-- What this does, in order:
--   1. upsert the 22 v2 roots (20 product roots on the home rail,
--      2 catalogue roots — store formats + fulfilment rules — off it)
--   2. upsert the 143 v2 leaves with search_query + show_on_home_rail = false
--   3. write tax.category_gst_rates for every leaf, keyed to the workbook's GST slug
--   4. rebuild the PHARMA curated header list as the v2 tree
--   5. retire every legacy PHARMA node (soft delete) and drop its GST row
--   6. re-map every live PHARMA listing: name rules, then legacy label rules; unmatched listings
--      keep their label and lose the stale link (reported by diagnostics/pharma-v2-out-of-scope.sql)
--   7. point every PHARMA store at its Pharmacy Format leaf
--   8. never leave a live listing pointing at a retired node
--
-- Idempotent: re-running it converges (upserts + set-based re-map).
-- Rollback (single statement each, run in this order):
--   update taxonomy.categories set is_active = true, deleted_at = null, delete_reason = ''
--    where app='PHARMA' and id not like 'cat\_ph2\_%' and id not like 'sub\_ph2\_%';
--   update catalog.products set taxonomy_category_id = null where app='PHARMA';
--   delete from taxonomy.category_headers where header='PHARMA'
--    and category_id in (select id from taxonomy.categories where app='PHARMA' and (id like 'cat\_ph2\_%' or id like 'sub\_ph2\_%'));
--   delete from taxonomy.categories where app='PHARMA' and (id like 'cat\_ph2\_%' or id like 'sub\_ph2\_%');
--   -- store pointers and category chips are restored from 0118/0120 by re-running them.
--
-- Apply after 0167_category_rail_image.sql.

begin;

-- ============================================================ 1. the v2 roots (22)
insert into taxonomy.categories
  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,
   created_by, updated_by, price_tier_set)
values
  ('cat_ph2_life_saving_drugs', 'PHARMA'::app_brand, 'Life-Saving Drugs', 'life-saving-drugs', null, 'life saving drugs', true, 1, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_general_medicine', 'PHARMA'::app_brand, 'General Medicine', 'general-medicine', null, 'general medicine', true, 2, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_chronic_care', 'PHARMA'::app_brand, 'Chronic Care', 'chronic-care', null, 'chronic care', true, 3, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_ent_medicals', 'PHARMA'::app_brand, 'ENT Medicals', 'ent-medicals', null, 'ent medicals', true, 4, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_eye_medicals', 'PHARMA'::app_brand, 'Eye Medicals', 'eye-medicals', null, 'eye medicals', true, 5, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_dental_medicals', 'PHARMA'::app_brand, 'Dental Medicals', 'dental-medicals', null, 'dental medicals', true, 6, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_dermatology', 'PHARMA'::app_brand, 'Dermatology', 'dermatology', null, 'dermatology', true, 7, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_pediatric_care', 'PHARMA'::app_brand, 'Pediatric Care', 'pediatric-care', null, 'pediatric care', true, 8, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_women_health', 'PHARMA'::app_brand, 'Women Health', 'women-health', null, 'women health', true, 9, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_veterinary_medicals', 'PHARMA'::app_brand, 'Veterinary Medicals', 'veterinary-medicals', null, 'veterinary medicals', true, 10, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_ayurvedic', 'PHARMA'::app_brand, 'Ayurvedic', 'ayurvedic', null, 'ayurvedic', true, 11, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_homeopathy', 'PHARMA'::app_brand, 'Homeopathy', 'homeopathy', null, 'homeopathy', true, 12, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_siddha_unani', 'PHARMA'::app_brand, 'Siddha Unani', 'siddha-unani', null, 'siddha unani', true, 13, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_first_aid', 'PHARMA'::app_brand, 'First Aid', 'first-aid', null, 'first aid', true, 14, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_medical_devices', 'PHARMA'::app_brand, 'Medical Devices', 'medical-devices', null, 'medical devices', true, 15, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_orthopedic_supports', 'PHARMA'::app_brand, 'Orthopedic Supports', 'orthopedic-supports', null, 'orthopedic supports', true, 16, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_surgical_consumables', 'PHARMA'::app_brand, 'Surgical Consumables', 'surgical-consumables', null, 'surgical consumables', true, 17, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_otc_wellness', 'PHARMA'::app_brand, 'OTC Wellness', 'otc-wellness', null, 'otc wellness', true, 18, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_de_addiction', 'PHARMA'::app_brand, 'De-Addiction', 'de-addiction', null, 'de addiction', true, 19, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_clinical_nutrition', 'PHARMA'::app_brand, 'Clinical Nutrition', 'clinical-nutrition', null, 'clinical nutrition', true, 20, true, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_pharmacy_format', 'PHARMA'::app_brand, 'Pharmacy Format', 'pharmacy-format', null, 'pharmacy format', true, 21, false, 'migration:0168', 'migration:0168', 'standard'),
  ('cat_ph2_pharma_compliance', 'PHARMA'::app_brand, 'Pharma Compliance', 'pharma-compliance', null, 'pharma compliance', true, 22, false, 'migration:0168', 'migration:0168', 'standard')
on conflict (id) do update set
  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,
  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,
  show_on_home_rail = excluded.show_on_home_rail, deleted_at = null, delete_reason = '',
  updated_at = now(), updated_by = 'migration:0168';

-- ============================================================ 2. the v2 leaves (143)
insert into taxonomy.categories
  (id, app, name, slug, parent_id, search_query, is_active, sort_order, show_on_home_rail,
   created_by, updated_by, price_tier_set)
values
  ('sub_ph2_life_saving_drugs_notified_oncology_immunotherapy_drugs', 'PHARMA'::app_brand, 'Notified Oncology Immunotherapy Drugs', 'notified-oncology-immunotherapy-drugs', 'cat_ph2_life_saving_drugs', 'notified oncology immunotherapy drugs', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_life_saving_drugs_notified_rare_disease_drugs', 'PHARMA'::app_brand, 'Notified Rare Disease Drugs', 'notified-rare-disease-drugs', 'cat_ph2_life_saving_drugs', 'notified rare disease drugs', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_life_saving_drugs_notified_critical_care_blood_factors', 'PHARMA'::app_brand, 'Notified Critical Care Blood Factors', 'notified-critical-care-blood-factors', 'cat_ph2_life_saving_drugs', 'notified critical care blood factors', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_fever_analgesics', 'PHARMA'::app_brand, 'Fever Analgesics', 'fever-analgesics', 'cat_ph2_general_medicine', 'fever analgesics', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_pain_relief_nsaids', 'PHARMA'::app_brand, 'Pain Relief NSAIDs', 'pain-relief-nsaids', 'cat_ph2_general_medicine', 'pain relief nsaids', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_cold_decongestants', 'PHARMA'::app_brand, 'Cold Decongestants', 'cold-decongestants', 'cat_ph2_general_medicine', 'cold decongestants', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_cough_syrups', 'PHARMA'::app_brand, 'Cough Syrups', 'cough-syrups', 'cat_ph2_general_medicine', 'cough syrups', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_antibiotics', 'PHARMA'::app_brand, 'Antibiotics', 'antibiotics', 'cat_ph2_general_medicine', 'antibiotics', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_antivirals', 'PHARMA'::app_brand, 'Antivirals', 'antivirals', 'cat_ph2_general_medicine', 'antivirals', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_antifungals', 'PHARMA'::app_brand, 'Antifungals', 'antifungals', 'cat_ph2_general_medicine', 'antifungals', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_acidity_antacids', 'PHARMA'::app_brand, 'Acidity Antacids', 'acidity-antacids', 'cat_ph2_general_medicine', 'acidity antacids', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_laxatives', 'PHARMA'::app_brand, 'Laxatives', 'laxatives', 'cat_ph2_general_medicine', 'laxatives', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_anti_diarrheal_formulations', 'PHARMA'::app_brand, 'Anti-Diarrheal Formulations', 'anti-diarrheal-formulations', 'cat_ph2_general_medicine', 'anti diarrheal formulations', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_anti_allergic_antihistamines', 'PHARMA'::app_brand, 'Anti-Allergic Antihistamines', 'anti-allergic-antihistamines', 'cat_ph2_general_medicine', 'anti allergic antihistamines', true, 11, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_oral_rehydration_salts', 'PHARMA'::app_brand, 'Oral Rehydration Salts', 'oral-rehydration-salts', 'cat_ph2_general_medicine', 'oral rehydration salts', true, 12, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_general_medicine_prescription_multivitamins', 'PHARMA'::app_brand, 'Prescription Multivitamins', 'prescription-multivitamins', 'cat_ph2_general_medicine', 'prescription multivitamins', true, 13, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_oral_anti_diabetics', 'PHARMA'::app_brand, 'Oral Anti-Diabetics', 'oral-anti-diabetics', 'cat_ph2_chronic_care', 'oral anti diabetics', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_insulin_pens', 'PHARMA'::app_brand, 'Insulin Pens', 'insulin-pens', 'cat_ph2_chronic_care', 'insulin pens', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_insulin_vials', 'PHARMA'::app_brand, 'Insulin Vials', 'insulin-vials', 'cat_ph2_chronic_care', 'insulin vials', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_cardiac_statins', 'PHARMA'::app_brand, 'Cardiac Statins', 'cardiac-statins', 'cat_ph2_chronic_care', 'cardiac statins', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_hypertension_antihypertensives', 'PHARMA'::app_brand, 'Hypertension Antihypertensives', 'hypertension-antihypertensives', 'cat_ph2_chronic_care', 'hypertension antihypertensives', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_blood_thinners', 'PHARMA'::app_brand, 'Blood Thinners', 'blood-thinners', 'cat_ph2_chronic_care', 'blood thinners', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_asthma_inhalers', 'PHARMA'::app_brand, 'Asthma Inhalers', 'asthma-inhalers', 'cat_ph2_chronic_care', 'asthma inhalers', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_nebulizer_respules', 'PHARMA'::app_brand, 'Nebulizer Respules', 'nebulizer-respules', 'cat_ph2_chronic_care', 'nebulizer respules', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_thyroid_medications', 'PHARMA'::app_brand, 'Thyroid Medications', 'thyroid-medications', 'cat_ph2_chronic_care', 'thyroid medications', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_neurology_epilepsy_medications', 'PHARMA'::app_brand, 'Neurology Epilepsy Medications', 'neurology-epilepsy-medications', 'cat_ph2_chronic_care', 'neurology epilepsy medications', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_psychiatry_medications', 'PHARMA'::app_brand, 'Psychiatry Medications', 'psychiatry-medications', 'cat_ph2_chronic_care', 'psychiatry medications', true, 11, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_urology_kidney_care', 'PHARMA'::app_brand, 'Urology Kidney Care', 'urology-kidney-care', 'cat_ph2_chronic_care', 'urology kidney care', true, 12, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_hepatology_liver_care', 'PHARMA'::app_brand, 'Hepatology Liver Care', 'hepatology-liver-care', 'cat_ph2_chronic_care', 'hepatology liver care', true, 13, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_arthritis_bone_health', 'PHARMA'::app_brand, 'Arthritis Bone Health', 'arthritis-bone-health', 'cat_ph2_chronic_care', 'arthritis bone health', true, 14, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_chronic_care_non_exempt_oncology_drugs', 'PHARMA'::app_brand, 'Non-Exempt Oncology Drugs', 'non-exempt-oncology-drugs', 'cat_ph2_chronic_care', 'non exempt oncology drugs', true, 15, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_ear_wax_drops', 'PHARMA'::app_brand, 'Ear Wax Drops', 'ear-wax-drops', 'cat_ph2_ent_medicals', 'ear wax drops', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_antibiotic_ear_drops', 'PHARMA'::app_brand, 'Antibiotic Ear Drops', 'antibiotic-ear-drops', 'cat_ph2_ent_medicals', 'antibiotic ear drops', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_medicated_nasal_spray', 'PHARMA'::app_brand, 'Medicated Nasal Spray', 'medicated-nasal-spray', 'cat_ph2_ent_medicals', 'medicated nasal spray', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_saline_nasal_drops', 'PHARMA'::app_brand, 'Saline Nasal Drops', 'saline-nasal-drops', 'cat_ph2_ent_medicals', 'saline nasal drops', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_medicated_throat_lozenges', 'PHARMA'::app_brand, 'Medicated Throat Lozenges', 'medicated-throat-lozenges', 'cat_ph2_ent_medicals', 'medicated throat lozenges', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ent_medicals_medicated_gargle_solution', 'PHARMA'::app_brand, 'Medicated Gargle Solution', 'medicated-gargle-solution', 'cat_ph2_ent_medicals', 'medicated gargle solution', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_eye_medicals_lubricating_eye_drops', 'PHARMA'::app_brand, 'Lubricating Eye Drops', 'lubricating-eye-drops', 'cat_ph2_eye_medicals', 'lubricating eye drops', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_eye_medicals_antibiotic_eye_drops', 'PHARMA'::app_brand, 'Antibiotic Eye Drops', 'antibiotic-eye-drops', 'cat_ph2_eye_medicals', 'antibiotic eye drops', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_eye_medicals_anti_glaucoma_eye_drops', 'PHARMA'::app_brand, 'Anti-Glaucoma Eye Drops', 'anti-glaucoma-eye-drops', 'cat_ph2_eye_medicals', 'anti glaucoma eye drops', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dental_medicals_mouth_ulcer_gel', 'PHARMA'::app_brand, 'Mouth Ulcer Gel', 'mouth-ulcer-gel', 'cat_ph2_dental_medicals', 'mouth ulcer gel', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dental_medicals_medicated_desensitizing_toothpaste', 'PHARMA'::app_brand, 'Medicated Desensitizing Toothpaste', 'medicated-desensitizing-toothpaste', 'cat_ph2_dental_medicals', 'medicated desensitizing toothpaste', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dental_medicals_medicated_gum_paint', 'PHARMA'::app_brand, 'Medicated Gum Paint', 'medicated-gum-paint', 'cat_ph2_dental_medicals', 'medicated gum paint', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_anti_fungal_skin_cream', 'PHARMA'::app_brand, 'Anti-Fungal Skin Cream', 'anti-fungal-skin-cream', 'cat_ph2_dermatology', 'anti fungal skin cream', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_anti_bacterial_ointment', 'PHARMA'::app_brand, 'Anti-Bacterial Ointment', 'anti-bacterial-ointment', 'cat_ph2_dermatology', 'anti bacterial ointment', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_prescription_acne_gel', 'PHARMA'::app_brand, 'Prescription Acne Gel', 'prescription-acne-gel', 'cat_ph2_dermatology', 'prescription acne gel', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_eczema_psoriasis_cream', 'PHARMA'::app_brand, 'Eczema Psoriasis Cream', 'eczema-psoriasis-cream', 'cat_ph2_dermatology', 'eczema psoriasis cream', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_minoxidil_hair_regrowth_solution', 'PHARMA'::app_brand, 'Minoxidil Hair Regrowth Solution', 'minoxidil-hair-regrowth-solution', 'cat_ph2_dermatology', 'minoxidil hair regrowth solution', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_anti_dandruff_ketoconazole_shampoo', 'PHARMA'::app_brand, 'Anti-Dandruff Ketoconazole Shampoo', 'anti-dandruff-ketoconazole-shampoo', 'cat_ph2_dermatology', 'anti dandruff ketoconazole shampoo', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_medicated_syndet_soap', 'PHARMA'::app_brand, 'Medicated Syndet Soap', 'medicated-syndet-soap', 'cat_ph2_dermatology', 'medicated syndet soap', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_dermatological_sunscreen', 'PHARMA'::app_brand, 'Dermatological Sunscreen', 'dermatological-sunscreen', 'cat_ph2_dermatology', 'dermatological sunscreen', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_anti_aging_retinol_serum', 'PHARMA'::app_brand, 'Anti-Aging Retinol Serum', 'anti-aging-retinol-serum', 'cat_ph2_dermatology', 'anti aging retinol serum', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_dermatology_pigmentation_correction_cream', 'PHARMA'::app_brand, 'Pigmentation Correction Cream', 'pigmentation-correction-cream', 'cat_ph2_dermatology', 'pigmentation correction cream', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pediatric_care_pediatric_fever_drops', 'PHARMA'::app_brand, 'Pediatric Fever Drops', 'pediatric-fever-drops', 'cat_ph2_pediatric_care', 'pediatric fever drops', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pediatric_care_pediatric_cough_syrup', 'PHARMA'::app_brand, 'Pediatric Cough Syrup', 'pediatric-cough-syrup', 'cat_ph2_pediatric_care', 'pediatric cough syrup', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pediatric_care_pediatric_antibiotic_suspension', 'PHARMA'::app_brand, 'Pediatric Antibiotic Suspension', 'pediatric-antibiotic-suspension', 'cat_ph2_pediatric_care', 'pediatric antibiotic suspension', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_women_health_gynecology_formulations', 'PHARMA'::app_brand, 'Gynecology Formulations', 'gynecology-formulations', 'cat_ph2_women_health', 'gynecology formulations', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_women_health_prenatal_folic_acid', 'PHARMA'::app_brand, 'Prenatal Folic Acid', 'prenatal-folic-acid', 'cat_ph2_women_health', 'prenatal folic acid', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_women_health_oral_contraceptive_pills', 'PHARMA'::app_brand, 'Oral Contraceptive Pills', 'oral-contraceptive-pills', 'cat_ph2_women_health', 'oral contraceptive pills', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_women_health_pregnancy_test_kit', 'PHARMA'::app_brand, 'Pregnancy Test Kit', 'pregnancy-test-kit', 'cat_ph2_women_health', 'pregnancy test kit', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_women_health_ovulation_test_kit', 'PHARMA'::app_brand, 'Ovulation Test Kit', 'ovulation-test-kit', 'cat_ph2_women_health', 'ovulation test kit', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_dog_allopathic_medicine', 'PHARMA'::app_brand, 'Dog Allopathic Medicine', 'dog-allopathic-medicine', 'cat_ph2_veterinary_medicals', 'dog allopathic medicine', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_cat_allopathic_medicine', 'PHARMA'::app_brand, 'Cat Allopathic Medicine', 'cat-allopathic-medicine', 'cat_ph2_veterinary_medicals', 'cat allopathic medicine', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_pet_dewormer_tablets', 'PHARMA'::app_brand, 'Pet Dewormer Tablets', 'pet-dewormer-tablets', 'cat_ph2_veterinary_medicals', 'pet dewormer tablets', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_pet_tick_flea_treatment', 'PHARMA'::app_brand, 'Pet Tick Flea Treatment', 'pet-tick-flea-treatment', 'cat_ph2_veterinary_medicals', 'pet tick flea treatment', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_pet_medicated_shampoo', 'PHARMA'::app_brand, 'Pet Medicated Shampoo', 'pet-medicated-shampoo', 'cat_ph2_veterinary_medicals', 'pet medicated shampoo', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_pet_joint_supplements', 'PHARMA'::app_brand, 'Pet Joint Supplements', 'pet-joint-supplements', 'cat_ph2_veterinary_medicals', 'pet joint supplements', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_cattle_livestock_medicine', 'PHARMA'::app_brand, 'Cattle Livestock Medicine', 'cattle-livestock-medicine', 'cat_ph2_veterinary_medicals', 'cattle livestock medicine', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_poultry_avian_medicine', 'PHARMA'::app_brand, 'Poultry Avian Medicine', 'poultry-avian-medicine', 'cat_ph2_veterinary_medicals', 'poultry avian medicine', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_aquaculture_fish_medicine', 'PHARMA'::app_brand, 'Aquaculture Fish Medicine', 'aquaculture-fish-medicine', 'cat_ph2_veterinary_medicals', 'aquaculture fish medicine', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_veterinary_medicals_veterinary_surgical_kit', 'PHARMA'::app_brand, 'Veterinary Surgical Kit', 'veterinary-surgical-kit', 'cat_ph2_veterinary_medicals', 'veterinary surgical kit', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ayurvedic_ayurvedic_churna', 'PHARMA'::app_brand, 'Ayurvedic Churna', 'ayurvedic-churna', 'cat_ph2_ayurvedic', 'ayurvedic churna', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ayurvedic_ayurvedic_asava_arishta', 'PHARMA'::app_brand, 'Ayurvedic Asava Arishta', 'ayurvedic-asava-arishta', 'cat_ph2_ayurvedic', 'ayurvedic asava arishta', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ayurvedic_ayurvedic_kashayam', 'PHARMA'::app_brand, 'Ayurvedic Kashayam', 'ayurvedic-kashayam', 'cat_ph2_ayurvedic', 'ayurvedic kashayam', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ayurvedic_ayurvedic_lehyam', 'PHARMA'::app_brand, 'Ayurvedic Lehyam', 'ayurvedic-lehyam', 'cat_ph2_ayurvedic', 'ayurvedic lehyam', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_ayurvedic_ayurvedic_medicated_oil', 'PHARMA'::app_brand, 'Ayurvedic Medicated Oil', 'ayurvedic-medicated-oil', 'cat_ph2_ayurvedic', 'ayurvedic medicated oil', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_homeopathy_homeopathic_dilutions', 'PHARMA'::app_brand, 'Homeopathic Dilutions', 'homeopathic-dilutions', 'cat_ph2_homeopathy', 'homeopathic dilutions', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_homeopathy_homeopathic_mother_tinctures', 'PHARMA'::app_brand, 'Homeopathic Mother Tinctures', 'homeopathic-mother-tinctures', 'cat_ph2_homeopathy', 'homeopathic mother tinctures', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_homeopathy_homeopathic_biochemic_salts', 'PHARMA'::app_brand, 'Homeopathic Biochemic Salts', 'homeopathic-biochemic-salts', 'cat_ph2_homeopathy', 'homeopathic biochemic salts', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_siddha_unani_siddha_medicine', 'PHARMA'::app_brand, 'Siddha Medicine', 'siddha-medicine', 'cat_ph2_siddha_unani', 'siddha medicine', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_siddha_unani_unani_medicine', 'PHARMA'::app_brand, 'Unani Medicine', 'unani-medicine', 'cat_ph2_siddha_unani', 'unani medicine', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_adhesive_bandages', 'PHARMA'::app_brand, 'Adhesive Bandages', 'adhesive-bandages', 'cat_ph2_first_aid', 'adhesive bandages', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_crepe_bandage', 'PHARMA'::app_brand, 'Crepe Bandage', 'crepe-bandage', 'cat_ph2_first_aid', 'crepe bandage', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_sterile_gauze_roll', 'PHARMA'::app_brand, 'Sterile Gauze Roll', 'sterile-gauze-roll', 'cat_ph2_first_aid', 'sterile gauze roll', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_absorbent_surgical_cotton', 'PHARMA'::app_brand, 'Absorbent Surgical Cotton', 'absorbent-surgical-cotton', 'cat_ph2_first_aid', 'absorbent surgical cotton', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_antiseptic_liquid', 'PHARMA'::app_brand, 'Antiseptic Liquid', 'antiseptic-liquid', 'cat_ph2_first_aid', 'antiseptic liquid', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_first_aid_povidone_iodine_ointment', 'PHARMA'::app_brand, 'Povidone-Iodine Ointment', 'povidone-iodine-ointment', 'cat_ph2_first_aid', 'povidone iodine ointment', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_blood_pressure_monitor', 'PHARMA'::app_brand, 'Blood Pressure Monitor', 'blood-pressure-monitor', 'cat_ph2_medical_devices', 'blood pressure monitor', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_glucometer', 'PHARMA'::app_brand, 'Glucometer', 'glucometer', 'cat_ph2_medical_devices', 'glucometer', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_blood_glucose_test_strips', 'PHARMA'::app_brand, 'Blood Glucose Test Strips', 'blood-glucose-test-strips', 'cat_ph2_medical_devices', 'blood glucose test strips', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_glucose_lancets', 'PHARMA'::app_brand, 'Glucose Lancets', 'glucose-lancets', 'cat_ph2_medical_devices', 'glucose lancets', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_pulse_oximeter', 'PHARMA'::app_brand, 'Pulse Oximeter', 'pulse-oximeter', 'cat_ph2_medical_devices', 'pulse oximeter', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_digital_thermometer', 'PHARMA'::app_brand, 'Digital Thermometer', 'digital-thermometer', 'cat_ph2_medical_devices', 'digital thermometer', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_infrared_thermometer', 'PHARMA'::app_brand, 'Infrared Thermometer', 'infrared-thermometer', 'cat_ph2_medical_devices', 'infrared thermometer', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_nebulizer_machine', 'PHARMA'::app_brand, 'Nebulizer Machine', 'nebulizer-machine', 'cat_ph2_medical_devices', 'nebulizer machine', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_steam_vaporizer', 'PHARMA'::app_brand, 'Steam Vaporizer', 'steam-vaporizer', 'cat_ph2_medical_devices', 'steam vaporizer', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_cpap_machine', 'PHARMA'::app_brand, 'CPAP Machine', 'cpap-machine', 'cat_ph2_medical_devices', 'cpap machine', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_medical_devices_oxygen_concentrator', 'PHARMA'::app_brand, 'Oxygen Concentrator', 'oxygen-concentrator', 'cat_ph2_medical_devices', 'oxygen concentrator', true, 11, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_knee_cap_support', 'PHARMA'::app_brand, 'Knee Cap Support', 'knee-cap-support', 'cat_ph2_orthopedic_supports', 'knee cap support', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_lumbar_back_belt', 'PHARMA'::app_brand, 'Lumbar Back Belt', 'lumbar-back-belt', 'cat_ph2_orthopedic_supports', 'lumbar back belt', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_cervical_collar', 'PHARMA'::app_brand, 'Cervical Collar', 'cervical-collar', 'cat_ph2_orthopedic_supports', 'cervical collar', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_ankle_binder', 'PHARMA'::app_brand, 'Ankle Binder', 'ankle-binder', 'cat_ph2_orthopedic_supports', 'ankle binder', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_wheelchair', 'PHARMA'::app_brand, 'Wheelchair', 'wheelchair', 'cat_ph2_orthopedic_supports', 'wheelchair', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_orthopedic_supports_walking_stick', 'PHARMA'::app_brand, 'Walking Stick', 'walking-stick', 'cat_ph2_orthopedic_supports', 'walking stick', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_disposable_syringes', 'PHARMA'::app_brand, 'Disposable Syringes', 'disposable-syringes', 'cat_ph2_surgical_consumables', 'disposable syringes', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_insulin_pen_needles', 'PHARMA'::app_brand, 'Insulin Pen Needles', 'insulin-pen-needles', 'cat_ph2_surgical_consumables', 'insulin pen needles', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_surgical_gloves', 'PHARMA'::app_brand, 'Surgical Gloves', 'surgical-gloves', 'cat_ph2_surgical_consumables', 'surgical gloves', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_n95_surgical_masks', 'PHARMA'::app_brand, 'N95 Surgical Masks', 'n95-surgical-masks', 'cat_ph2_surgical_consumables', 'n95 surgical masks', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_adult_diapers', 'PHARMA'::app_brand, 'Adult Diapers', 'adult-diapers', 'cat_ph2_surgical_consumables', 'adult diapers', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_surgical_consumables_hospital_underpads', 'PHARMA'::app_brand, 'Hospital Underpads', 'hospital-underpads', 'cat_ph2_surgical_consumables', 'hospital underpads', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_otc_herbal_soap', 'PHARMA'::app_brand, 'OTC Herbal Soap', 'otc-herbal-soap', 'cat_ph2_otc_wellness', 'otc herbal soap', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_otc_herbal_shampoo', 'PHARMA'::app_brand, 'OTC Herbal Shampoo', 'otc-herbal-shampoo', 'cat_ph2_otc_wellness', 'otc herbal shampoo', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_otc_herbal_toothpaste', 'PHARMA'::app_brand, 'OTC Herbal Toothpaste', 'otc-herbal-toothpaste', 'cat_ph2_otc_wellness', 'otc herbal toothpaste', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_pain_relief_balm', 'PHARMA'::app_brand, 'Pain Relief Balm', 'pain-relief-balm', 'cat_ph2_otc_wellness', 'pain relief balm', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_pain_relief_spray', 'PHARMA'::app_brand, 'Pain Relief Spray', 'pain-relief-spray', 'cat_ph2_otc_wellness', 'pain relief spray', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_antacid_liquid', 'PHARMA'::app_brand, 'Antacid Liquid', 'antacid-liquid', 'cat_ph2_otc_wellness', 'antacid liquid', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_otc_wellness_otc_cough_drops', 'PHARMA'::app_brand, 'OTC Cough Drops', 'otc-cough-drops', 'cat_ph2_otc_wellness', 'otc cough drops', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_de_addiction_nicotine_gum', 'PHARMA'::app_brand, 'Nicotine Gum', 'nicotine-gum', 'cat_ph2_de_addiction', 'nicotine gum', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_de_addiction_nicotine_lozenges', 'PHARMA'::app_brand, 'Nicotine Lozenges', 'nicotine-lozenges', 'cat_ph2_de_addiction', 'nicotine lozenges', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_de_addiction_nicotine_transdermal_patch', 'PHARMA'::app_brand, 'Nicotine Transdermal Patch', 'nicotine-transdermal-patch', 'cat_ph2_de_addiction', 'nicotine transdermal patch', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_clinical_nutrition_whey_protein_supplement', 'PHARMA'::app_brand, 'Whey Protein Supplement', 'whey-protein-supplement', 'cat_ph2_clinical_nutrition', 'whey protein supplement', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_clinical_nutrition_mass_gainer_supplement', 'PHARMA'::app_brand, 'Mass Gainer Supplement', 'mass-gainer-supplement', 'cat_ph2_clinical_nutrition', 'mass gainer supplement', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_clinical_nutrition_amino_acid_supplement', 'PHARMA'::app_brand, 'Amino Acid Supplement', 'amino-acid-supplement', 'cat_ph2_clinical_nutrition', 'amino acid supplement', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'PHARMA'::app_brand, 'General Allopathic Pharmacy', 'general-allopathic-pharmacy', 'cat_ph2_pharmacy_format', 'general allopathic pharmacy', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_hospital_attached_24x7_pharmacy', 'PHARMA'::app_brand, 'Hospital-Attached 24x7 Pharmacy', 'hospital-attached-24x7-pharmacy', 'cat_ph2_pharmacy_format', 'hospital attached 24x7 pharmacy', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_ent_eye_dental_specialty_pharmacy', 'PHARMA'::app_brand, 'ENT Eye Dental Specialty Pharmacy', 'ent-eye-dental-specialty-pharmacy', 'cat_ph2_pharmacy_format', 'ent eye dental specialty pharmacy', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_dedicated_veterinary_pharmacy', 'PHARMA'::app_brand, 'Dedicated Veterinary Pharmacy', 'dedicated-veterinary-pharmacy', 'cat_ph2_pharmacy_format', 'dedicated veterinary pharmacy', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_ayush_dispensary', 'PHARMA'::app_brand, 'AYUSH Dispensary', 'ayush-dispensary', 'cat_ph2_pharmacy_format', 'ayush dispensary', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharmacy_format_surgical_devices_store', 'PHARMA'::app_brand, 'Surgical Devices Store', 'surgical-devices-store', 'cat_ph2_pharmacy_format', 'surgical devices store', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_otc_direct_checkout', 'PHARMA'::app_brand, 'OTC Direct Checkout', 'otc-direct-checkout', 'cat_ph2_pharma_compliance', 'otc direct checkout', true, 1, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_schedule_h_prescription_mandatory', 'PHARMA'::app_brand, 'Schedule H Prescription Mandatory', 'schedule-h-prescription-mandatory', 'cat_ph2_pharma_compliance', 'schedule h prescription mandatory', true, 2, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_schedule_h1_register_prescription', 'PHARMA'::app_brand, 'Schedule H1 Register Prescription', 'schedule-h1-register-prescription', 'cat_ph2_pharma_compliance', 'schedule h1 register prescription', true, 3, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_schedule_x_hard_delivery_block', 'PHARMA'::app_brand, 'Schedule X Hard Delivery Block', 'schedule-x-hard-delivery-block', 'cat_ph2_pharma_compliance', 'schedule x hard delivery block', true, 4, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_schedule_g_medical_supervision_warning', 'PHARMA'::app_brand, 'Schedule G Medical Supervision Warning', 'schedule-g-medical-supervision-warning', 'cat_ph2_pharma_compliance', 'schedule g medical supervision warning', true, 5, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_prescription_upload_quote_digitization', 'PHARMA'::app_brand, 'Prescription Upload Quote Digitization', 'prescription-upload-quote-digitization', 'cat_ph2_pharma_compliance', 'prescription upload quote digitization', true, 6, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_tele_doctor_consultation_fallback', 'PHARMA'::app_brand, 'Tele-Doctor Consultation Fallback', 'tele-doctor-consultation-fallback', 'cat_ph2_pharma_compliance', 'tele doctor consultation fallback', true, 7, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_same_salt_generic_substitution', 'PHARMA'::app_brand, 'Same-Salt Generic Substitution', 'same-salt-generic-substitution', 'cat_ph2_pharma_compliance', 'same salt generic substitution', true, 8, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_strip_loose_tablet_unit_splitting', 'PHARMA'::app_brand, 'Strip Loose Tablet Unit Splitting', 'strip-loose-tablet-unit-splitting', 'cat_ph2_pharma_compliance', 'strip loose tablet unit splitting', true, 9, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_cold_chain_2c_8c_ice_pack_mandatory', 'PHARMA'::app_brand, 'Cold-Chain 2C-8C Ice-Pack Mandatory', 'cold-chain-2c-8c-ice-pack-mandatory', 'cat_ph2_pharma_compliance', 'cold chain 2c 8c ice pack mandatory', true, 10, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_minimum_90_day_shelf_life_guard', 'PHARMA'::app_brand, 'Minimum 90-Day Shelf-Life Guard', 'minimum-90-day-shelf-life-guard', 'cat_ph2_pharma_compliance', 'minimum 90 day shelf life guard', true, 11, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_batch_expiry_invoice_logging', 'PHARMA'::app_brand, 'Batch Expiry Invoice Logging', 'batch-expiry-invoice-logging', 'cat_ph2_pharma_compliance', 'batch expiry invoice logging', true, 12, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_veterinary_hard_catalog_isolation', 'PHARMA'::app_brand, 'Veterinary Hard Catalog Isolation', 'veterinary-hard-catalog-isolation', 'cat_ph2_pharma_compliance', 'veterinary hard catalog isolation', true, 13, false, 'migration:0168', 'migration:0168', 'standard'),
  ('sub_ph2_pharma_compliance_discreet_opaque_packaging', 'PHARMA'::app_brand, 'Discreet Opaque Packaging', 'discreet-opaque-packaging', 'cat_ph2_pharma_compliance', 'discreet opaque packaging', true, 14, false, 'migration:0168', 'migration:0168', 'standard')
on conflict (id) do update set
  name = excluded.name, slug = excluded.slug, parent_id = excluded.parent_id,
  search_query = excluded.search_query, is_active = true, sort_order = excluded.sort_order,
  show_on_home_rail = false, deleted_at = null, delete_reason = '',
  updated_at = now(), updated_by = 'migration:0168';

-- ============================================================ 3. GST per leaf (tax.category_gst_rates)
insert into tax.category_gst_rates (category_id, gst_rate_pct, gst_rate_category_id, is_active, updated_by)
values
  ('sub_ph2_life_saving_drugs_notified_oncology_immunotherapy_drugs', 0, 'gst-pharma-lifesaving', true, 'migration:0168'),
  ('sub_ph2_life_saving_drugs_notified_rare_disease_drugs', 0, 'gst-pharma-lifesaving', true, 'migration:0168'),
  ('sub_ph2_life_saving_drugs_notified_critical_care_blood_factors', 0, 'gst-pharma-lifesaving', true, 'migration:0168'),
  ('sub_ph2_general_medicine_fever_analgesics', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_pain_relief_nsaids', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_cold_decongestants', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_cough_syrups', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_antibiotics', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_antivirals', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_antifungals', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_acidity_antacids', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_laxatives', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_anti_diarrheal_formulations', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_anti_allergic_antihistamines', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_oral_rehydration_salts', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_general_medicine_prescription_multivitamins', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_oral_anti_diabetics', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_insulin_pens', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_insulin_vials', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_cardiac_statins', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_hypertension_antihypertensives', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_blood_thinners', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_asthma_inhalers', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_nebulizer_respules', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_thyroid_medications', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_neurology_epilepsy_medications', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_psychiatry_medications', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_urology_kidney_care', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_hepatology_liver_care', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_arthritis_bone_health', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_chronic_care_non_exempt_oncology_drugs', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_ear_wax_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_antibiotic_ear_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_medicated_nasal_spray', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_saline_nasal_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_medicated_throat_lozenges', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ent_medicals_medicated_gargle_solution', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_eye_medicals_lubricating_eye_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_eye_medicals_antibiotic_eye_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_eye_medicals_anti_glaucoma_eye_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dental_medicals_mouth_ulcer_gel', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dental_medicals_medicated_desensitizing_toothpaste', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_dental_medicals_medicated_gum_paint', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_dermatology_anti_fungal_skin_cream', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dermatology_anti_bacterial_ointment', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dermatology_prescription_acne_gel', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dermatology_eczema_psoriasis_cream', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dermatology_minoxidil_hair_regrowth_solution', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_dermatology_anti_dandruff_ketoconazole_shampoo', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_dermatology_medicated_syndet_soap', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_dermatology_dermatological_sunscreen', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_dermatology_anti_aging_retinol_serum', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_dermatology_pigmentation_correction_cream', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_pediatric_care_pediatric_fever_drops', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pediatric_care_pediatric_cough_syrup', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pediatric_care_pediatric_antibiotic_suspension', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_women_health_gynecology_formulations', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_women_health_prenatal_folic_acid', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_women_health_oral_contraceptive_pills', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_women_health_pregnancy_test_kit', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_women_health_ovulation_test_kit', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_dog_allopathic_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_cat_allopathic_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_pet_dewormer_tablets', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_pet_tick_flea_treatment', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_pet_medicated_shampoo', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_pet_joint_supplements', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_cattle_livestock_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_poultry_avian_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_aquaculture_fish_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_veterinary_medicals_veterinary_surgical_kit', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_ayurvedic_ayurvedic_churna', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ayurvedic_ayurvedic_asava_arishta', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ayurvedic_ayurvedic_kashayam', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ayurvedic_ayurvedic_lehyam', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_ayurvedic_ayurvedic_medicated_oil', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_homeopathy_homeopathic_dilutions', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_homeopathy_homeopathic_mother_tinctures', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_homeopathy_homeopathic_biochemic_salts', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_siddha_unani_siddha_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_siddha_unani_unani_medicine', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_first_aid_adhesive_bandages', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_first_aid_crepe_bandage', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_first_aid_sterile_gauze_roll', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_first_aid_absorbent_surgical_cotton', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_first_aid_antiseptic_liquid', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_first_aid_povidone_iodine_ointment', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_blood_pressure_monitor', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_glucometer', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_blood_glucose_test_strips', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_glucose_lancets', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_pulse_oximeter', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_digital_thermometer', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_infrared_thermometer', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_nebulizer_machine', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_steam_vaporizer', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_cpap_machine', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_medical_devices_oxygen_concentrator', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_knee_cap_support', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_lumbar_back_belt', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_cervical_collar', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_ankle_binder', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_wheelchair', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_orthopedic_supports_walking_stick', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_disposable_syringes', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_insulin_pen_needles', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_surgical_gloves', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_n95_surgical_masks', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_adult_diapers', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_surgical_consumables_hospital_underpads', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_otc_herbal_soap', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_otc_herbal_shampoo', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_otc_herbal_toothpaste', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_pain_relief_balm', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_pain_relief_spray', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_antacid_liquid', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_otc_wellness_otc_cough_drops', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_de_addiction_nicotine_gum', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_de_addiction_nicotine_lozenges', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_de_addiction_nicotine_transdermal_patch', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_clinical_nutrition_whey_protein_supplement', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_clinical_nutrition_mass_gainer_supplement', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_clinical_nutrition_amino_acid_supplement', 18, 'gst-pharma-cosmetics', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_general_allopathic_pharmacy', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_hospital_attached_24x7_pharmacy', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_ent_eye_dental_specialty_pharmacy', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_dedicated_veterinary_pharmacy', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_ayush_dispensary', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharmacy_format_surgical_devices_store', 5, 'gst-pharma-devices', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_otc_direct_checkout', 5, 'gst-pharma-otc', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_schedule_h_prescription_mandatory', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_schedule_h1_register_prescription', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_schedule_x_hard_delivery_block', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_schedule_g_medical_supervision_warning', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_prescription_upload_quote_digitization', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_tele_doctor_consultation_fallback', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_same_salt_generic_substitution', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_strip_loose_tablet_unit_splitting', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_cold_chain_2c_8c_ice_pack_mandatory', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_minimum_90_day_shelf_life_guard', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_batch_expiry_invoice_logging', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_veterinary_hard_catalog_isolation', 5, 'gst-pharma-general', true, 'migration:0168'),
  ('sub_ph2_pharma_compliance_discreet_opaque_packaging', 5, 'gst-pharma-devices', true, 'migration:0168')
on conflict (category_id) do update set
  gst_rate_pct = excluded.gst_rate_pct, gst_rate_category_id = excluded.gst_rate_category_id,
  is_active = true, updated_at = now(), updated_by = 'migration:0168';

-- ============================================================ 4. PHARMA header list = the v2 tree
delete from taxonomy.category_headers where header = 'PHARMA'
  and category_id in (select id from taxonomy.categories where app = 'PHARMA'
    and id not like E'cat\\_ph2\\_%' and id not like E'sub\\_ph2\\_%');
insert into taxonomy.category_headers (category_id, header)
select id, 'PHARMA' from taxonomy.categories where app = 'PHARMA'
  and (id like E'cat\\_ph2\\_%' or id like E'sub\\_ph2\\_%')
on conflict do nothing;

-- ============================================================ 5. retire the legacy PHARMA tree
update taxonomy.categories
   set is_active = false, deleted_at = now(), delete_reason = 'replaced by pharma taxonomy v2 (0168)',
       show_on_home_rail = false, updated_at = now(), updated_by = 'migration:0168'
 where app = 'PHARMA' and deleted_at is null
   and id not like E'cat\\_ph2\\_%' and id not like E'sub\\_ph2\\_%';
delete from tax.category_gst_rates g using taxonomy.categories c
 where g.category_id = c.id and c.app = 'PHARMA'
   and c.id not like E'cat\\_ph2\\_%' and c.id not like E'sub\\_ph2\\_%';

-- ============================================================ 6. re-map every PHARMA listing
-- Stale links into the retired tree are cleared first; the rules below are the only source of the
-- new link, so a listing the workbook cannot place stays honestly unlinked rather than mislabelled.
update catalog.products p
   set taxonomy_category_id = null, updated_at = now()
  from taxonomy.categories c
 where p.app = 'PHARMA'::app_brand and p.taxonomy_category_id = c.id
   and c.app = 'PHARMA' and c.deleted_at is not null;

-- name rules (first match wins, most specific first)
update catalog.products p
   set category = 'Pediatric Fever Drops', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_fever_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(paediatric|pediatric|calpol|gripe water|baby drops & oral relief|baby medicines)\y';

update catalog.products p
   set category = 'Pediatric Cough Syrup', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_cough_syrup', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(paediatric|pediatric) (cough)\y';

update catalog.products p
   set category = 'Pediatric Antibiotic Suspension', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_antibiotic_suspension', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(paediatric|pediatric) antibiotic\y';

update catalog.products p
   set category = 'Anti-Bacterial Ointment', taxonomy_category_id = 'sub_ph2_dermatology_anti_bacterial_ointment', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yrash cream\y';

update catalog.products p
   set category = 'Cough Syrups', taxonomy_category_id = 'sub_ph2_general_medicine_cough_syrups', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ycough syrup\y';

update catalog.products p
   set category = 'Cough Syrups', taxonomy_category_id = 'sub_ph2_general_medicine_cough_syrups', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(expectorant)\y';

update catalog.products p
   set category = 'Nicotine Transdermal Patch', taxonomy_category_id = 'sub_ph2_de_addiction_nicotine_transdermal_patch', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ynicotine\y';

update catalog.products p
   set category = 'Blood Pressure Monitor', taxonomy_category_id = 'sub_ph2_medical_devices_blood_pressure_monitor', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(bp|blood pressure) monitor\y';

update catalog.products p
   set category = 'Glucometer', taxonomy_category_id = 'sub_ph2_medical_devices_glucometer', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(glucometer|blood glucose meter)\y';

update catalog.products p
   set category = 'Blood Glucose Test Strips', taxonomy_category_id = 'sub_ph2_medical_devices_blood_glucose_test_strips', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(glucose|sugar) (test )?strips?\y';

update catalog.products p
   set category = 'Glucose Lancets', taxonomy_category_id = 'sub_ph2_medical_devices_glucose_lancets', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(lancets?)\y';

update catalog.products p
   set category = 'Pulse Oximeter', taxonomy_category_id = 'sub_ph2_medical_devices_pulse_oximeter', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(oximeter)\y';

update catalog.products p
   set category = 'Infrared Thermometer', taxonomy_category_id = 'sub_ph2_medical_devices_infrared_thermometer', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yinfrared thermometer\y';

update catalog.products p
   set category = 'Digital Thermometer', taxonomy_category_id = 'sub_ph2_medical_devices_digital_thermometer', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(forehead|digital) thermometer\y';

update catalog.products p
   set category = 'Nebulizer Machine', taxonomy_category_id = 'sub_ph2_medical_devices_nebulizer_machine', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ynebulizer\y';

update catalog.products p
   set category = 'Steam Vaporizer', taxonomy_category_id = 'sub_ph2_medical_devices_steam_vaporizer', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(vaporizer|steam inhaler)\y';

update catalog.products p
   set category = 'CPAP Machine', taxonomy_category_id = 'sub_ph2_medical_devices_cpap_machine', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ycpap\y';

update catalog.products p
   set category = 'Oxygen Concentrator', taxonomy_category_id = 'sub_ph2_medical_devices_oxygen_concentrator', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yoxygen concentrator\y';

update catalog.products p
   set category = 'Knee Cap Support', taxonomy_category_id = 'sub_ph2_orthopedic_supports_knee_cap_support', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yknee\y';

update catalog.products p
   set category = 'Lumbar Back Belt', taxonomy_category_id = 'sub_ph2_orthopedic_supports_lumbar_back_belt', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ylumbar\y';

update catalog.products p
   set category = 'Cervical Collar', taxonomy_category_id = 'sub_ph2_orthopedic_supports_cervical_collar', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ycervical\y';

update catalog.products p
   set category = 'Ankle Binder', taxonomy_category_id = 'sub_ph2_orthopedic_supports_ankle_binder', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yankle\y';

update catalog.products p
   set category = 'Wheelchair', taxonomy_category_id = 'sub_ph2_orthopedic_supports_wheelchair', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ywheelchair\y';

update catalog.products p
   set category = 'Walking Stick', taxonomy_category_id = 'sub_ph2_orthopedic_supports_walking_stick', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ywalking (stick|cane)\y';

update catalog.products p
   set category = 'Insulin Pen Needles', taxonomy_category_id = 'sub_ph2_surgical_consumables_insulin_pen_needles', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(insulin pen needle)\y';

update catalog.products p
   set category = 'Disposable Syringes', taxonomy_category_id = 'sub_ph2_surgical_consumables_disposable_syringes', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ysyringes?\y';

update catalog.products p
   set category = 'Surgical Gloves', taxonomy_category_id = 'sub_ph2_surgical_consumables_surgical_gloves', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ysurgical gloves?\y';

update catalog.products p
   set category = 'N95 Surgical Masks', taxonomy_category_id = 'sub_ph2_surgical_consumables_n95_surgical_masks', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(n95|surgical mask)\y';

update catalog.products p
   set category = 'Adult Diapers', taxonomy_category_id = 'sub_ph2_surgical_consumables_adult_diapers', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yadult diaper';

update catalog.products p
   set category = 'Hospital Underpads', taxonomy_category_id = 'sub_ph2_surgical_consumables_hospital_underpads', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(underpad|maternity pad)\y';

update catalog.products p
   set category = 'Adhesive Bandages', taxonomy_category_id = 'sub_ph2_first_aid_adhesive_bandages', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(adhesive bandage|band-?aid|bandage pack|hydrocolloid|first aid kit)\y';

update catalog.products p
   set category = 'Crepe Bandage', taxonomy_category_id = 'sub_ph2_first_aid_crepe_bandage', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ycrepe bandage\y';

update catalog.products p
   set category = 'Sterile Gauze Roll', taxonomy_category_id = 'sub_ph2_first_aid_sterile_gauze_roll', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ygauze\y';

update catalog.products p
   set category = 'Absorbent Surgical Cotton', taxonomy_category_id = 'sub_ph2_first_aid_absorbent_surgical_cotton', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(surgical )?cotton\y';

update catalog.products p
   set category = 'Antiseptic Liquid', taxonomy_category_id = 'sub_ph2_first_aid_antiseptic_liquid', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antiseptic liquid|dettol)\y';

update catalog.products p
   set category = 'Povidone-Iodine Ointment', taxonomy_category_id = 'sub_ph2_first_aid_povidone_iodine_ointment', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antiseptic (cream|ointment))\y';

update catalog.products p
   set category = 'Antiseptic Liquid', taxonomy_category_id = 'sub_ph2_first_aid_antiseptic_liquid', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(hand ?wash|hand sanitizer|sanitizer)\y';

update catalog.products p
   set category = 'Pain Relief Balm', taxonomy_category_id = 'sub_ph2_otc_wellness_pain_relief_balm', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(migraine)\y';

update catalog.products p
   set category = 'Povidone-Iodine Ointment', taxonomy_category_id = 'sub_ph2_first_aid_povidone_iodine_ointment', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ypovidone\y';

update catalog.products p
   set category = 'Fever Analgesics', taxonomy_category_id = 'sub_ph2_general_medicine_fever_analgesics', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(paracetamol|acetaminophen|dolo|calpol 650)\y';

update catalog.products p
   set category = 'Pain Relief NSAIDs', taxonomy_category_id = 'sub_ph2_general_medicine_pain_relief_nsaids', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(ibuprofen|diclofenac|aceclofenac|naproxen|nsaid)\y';

update catalog.products p
   set category = 'Anti-Allergic Antihistamines', taxonomy_category_id = 'sub_ph2_general_medicine_anti_allergic_antihistamines', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(cetirizine|levocetirizine|loratadine|fexofenadine|antihistamine|anti-?allergic)\y';

update catalog.products p
   set category = 'Acidity Antacids', taxonomy_category_id = 'sub_ph2_general_medicine_acidity_antacids', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antacid|omeprazole|pantoprazole|rabeprazole|acidity|gas relief)\y';

update catalog.products p
   set category = 'Laxatives', taxonomy_category_id = 'sub_ph2_general_medicine_laxatives', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(laxative|lactulose|isabgol)\y';

update catalog.products p
   set category = 'Oral Rehydration Salts', taxonomy_category_id = 'sub_ph2_general_medicine_oral_rehydration_salts', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(anti-?diarrh|ors|loperamide|oral rehydration)\y';

update catalog.products p
   set category = 'Cold Decongestants', taxonomy_category_id = 'sub_ph2_general_medicine_cold_decongestants', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(cold|decongestant|blocked nose|runny nose)\y';

update catalog.products p
   set category = 'Antibiotics', taxonomy_category_id = 'sub_ph2_general_medicine_antibiotics', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antibiotic|amoxicillin|azithromycin|cephalosporin)\y';

update catalog.products p
   set category = 'Antivirals', taxonomy_category_id = 'sub_ph2_general_medicine_antivirals', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antiviral|oseltamivir)\y';

update catalog.products p
   set category = 'Antifungals', taxonomy_category_id = 'sub_ph2_general_medicine_antifungals', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antifungal|fluconazole|clotrimazole)\y';

update catalog.products p
   set category = 'Oral Anti-Diabetics', taxonomy_category_id = 'sub_ph2_chronic_care_oral_anti_diabetics', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(metformin|glimepiride|anti-?diabetic)\y';

update catalog.products p
   set category = 'Insulin Pens', taxonomy_category_id = 'sub_ph2_chronic_care_insulin_pens', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yinsulin pen\y';

update catalog.products p
   set category = 'Insulin Vials', taxonomy_category_id = 'sub_ph2_chronic_care_insulin_vials', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yinsulin\y';

update catalog.products p
   set category = 'Cardiac Statins', taxonomy_category_id = 'sub_ph2_chronic_care_cardiac_statins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(atorvastatin|rosuvastatin|statin)\y';

update catalog.products p
   set category = 'Hypertension Antihypertensives', taxonomy_category_id = 'sub_ph2_chronic_care_hypertension_antihypertensives', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(amlodipine|telmisartan|losartan|ramipril|antihypertensive)\y';

update catalog.products p
   set category = 'Blood Thinners', taxonomy_category_id = 'sub_ph2_chronic_care_blood_thinners', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(blood thinner|clopidogrel|warfarin|ecosprin)\y';

update catalog.products p
   set category = 'Asthma Inhalers', taxonomy_category_id = 'sub_ph2_chronic_care_asthma_inhalers', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(salbutamol|inhaler|levolin)\y';

update catalog.products p
   set category = 'Nebulizer Respules', taxonomy_category_id = 'sub_ph2_chronic_care_nebulizer_respules', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(respule|budesonide)\y';

update catalog.products p
   set category = 'Thyroid Medications', taxonomy_category_id = 'sub_ph2_chronic_care_thyroid_medications', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(thyroid|thyroxine|levothyroxine)\y';

update catalog.products p
   set category = 'Neurology Epilepsy Medications', taxonomy_category_id = 'sub_ph2_chronic_care_neurology_epilepsy_medications', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(epilepsy|antiepileptic|levetiracetam)\y';

update catalog.products p
   set category = 'Psychiatry Medications', taxonomy_category_id = 'sub_ph2_chronic_care_psychiatry_medications', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(psychiatry|antidepressant|antipsychotic)\y';

update catalog.products p
   set category = 'Urology Kidney Care', taxonomy_category_id = 'sub_ph2_chronic_care_urology_kidney_care', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(urinary|kidney)\y';

update catalog.products p
   set category = 'Hepatology Liver Care', taxonomy_category_id = 'sub_ph2_chronic_care_hepatology_liver_care', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(liver|hepatoprotective)\y';

update catalog.products p
   set category = 'Arthritis Bone Health', taxonomy_category_id = 'sub_ph2_chronic_care_arthritis_bone_health', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(arthritis|glucosamine|chondroitin)\y';

update catalog.products p
   set category = 'Ear Wax Drops', taxonomy_category_id = 'sub_ph2_ent_medicals_ear_wax_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\year (wax|drops)';

update catalog.products p
   set category = 'Medicated Nasal Spray', taxonomy_category_id = 'sub_ph2_ent_medicals_medicated_nasal_spray', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(nasal (spray|decongestant))\y';

update catalog.products p
   set category = 'Saline Nasal Drops', taxonomy_category_id = 'sub_ph2_ent_medicals_saline_nasal_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(saline (nasal|nose))\y';

update catalog.products p
   set category = 'Medicated Throat Lozenges', taxonomy_category_id = 'sub_ph2_ent_medicals_medicated_throat_lozenges', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(lozenges?|throat drops?)\y';

update catalog.products p
   set category = 'Medicated Gargle Solution', taxonomy_category_id = 'sub_ph2_ent_medicals_medicated_gargle_solution', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ygargle\y';

update catalog.products p
   set category = 'Lubricating Eye Drops', taxonomy_category_id = 'sub_ph2_eye_medicals_lubricating_eye_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(eye drops?)\y';

update catalog.products p
   set category = 'Mouth Ulcer Gel', taxonomy_category_id = 'sub_ph2_dental_medicals_mouth_ulcer_gel', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(mouth ulcer)\y';

update catalog.products p
   set category = 'Medicated Desensitizing Toothpaste', taxonomy_category_id = 'sub_ph2_dental_medicals_medicated_desensitizing_toothpaste', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(desensiti[sz]ing toothpaste)\y';

update catalog.products p
   set category = 'Medicated Gum Paint', taxonomy_category_id = 'sub_ph2_dental_medicals_medicated_gum_paint', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(gum paint)\y';

update catalog.products p
   set category = 'Anti-Fungal Skin Cream', taxonomy_category_id = 'sub_ph2_dermatology_anti_fungal_skin_cream', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(anti-?fungal (skin )?cream)\y';

update catalog.products p
   set category = 'Anti-Bacterial Ointment', taxonomy_category_id = 'sub_ph2_dermatology_anti_bacterial_ointment', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(anti-?bacterial ointment)\y';

update catalog.products p
   set category = 'Prescription Acne Gel', taxonomy_category_id = 'sub_ph2_dermatology_prescription_acne_gel', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(acne gel)\y';

update catalog.products p
   set category = 'Eczema Psoriasis Cream', taxonomy_category_id = 'sub_ph2_dermatology_eczema_psoriasis_cream', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(eczema|psoriasis)\y';

update catalog.products p
   set category = 'Minoxidil Hair Regrowth Solution', taxonomy_category_id = 'sub_ph2_dermatology_minoxidil_hair_regrowth_solution', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yminoxidil\y';

update catalog.products p
   set category = 'Anti-Dandruff Ketoconazole Shampoo', taxonomy_category_id = 'sub_ph2_dermatology_anti_dandruff_ketoconazole_shampoo', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(ketoconazole|anti-?dandruff)\y';

update catalog.products p
   set category = 'Medicated Syndet Soap', taxonomy_category_id = 'sub_ph2_dermatology_medicated_syndet_soap', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(syndet|medicated soap)\y';

update catalog.products p
   set category = 'Dermatological Sunscreen', taxonomy_category_id = 'sub_ph2_dermatology_dermatological_sunscreen', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(sunscreen|spf)\y';

update catalog.products p
   set category = 'Anti-Aging Retinol Serum', taxonomy_category_id = 'sub_ph2_dermatology_anti_aging_retinol_serum', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(retinol)\y';

update catalog.products p
   set category = 'Pigmentation Correction Cream', taxonomy_category_id = 'sub_ph2_dermatology_pigmentation_correction_cream', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(pigmentation)\y';

update catalog.products p
   set category = 'Prenatal Folic Acid', taxonomy_category_id = 'sub_ph2_women_health_prenatal_folic_acid', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(prenatal|folic acid)\y';

update catalog.products p
   set category = 'Oral Contraceptive Pills', taxonomy_category_id = 'sub_ph2_women_health_oral_contraceptive_pills', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(contraceptive|birth control|i-?pill)\y';

update catalog.products p
   set category = 'Pregnancy Test Kit', taxonomy_category_id = 'sub_ph2_women_health_pregnancy_test_kit', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ypregnancy test\y';

update catalog.products p
   set category = 'Ovulation Test Kit', taxonomy_category_id = 'sub_ph2_women_health_ovulation_test_kit', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yovulation\y';

update catalog.products p
   set category = 'Ayurvedic Churna', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_churna', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(churna)\y';

update catalog.products p
   set category = 'Ayurvedic Churna', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_churna', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(ashwagandha|triphala)\y';

update catalog.products p
   set category = 'Ayurvedic Kashayam', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_kashayam', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(tulsi drops?)\y';

update catalog.products p
   set category = 'Ayurvedic Asava Arishta', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_asava_arishta', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(asava|arishta)\y';

update catalog.products p
   set category = 'Ayurvedic Kashayam', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_kashayam', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(kashayam)\y';

update catalog.products p
   set category = 'Ayurvedic Lehyam', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_lehyam', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(lehyam|chyawanprash)\y';

update catalog.products p
   set category = 'Ayurvedic Medicated Oil', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_medicated_oil', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(thailam|ayurvedic oil)\y';

update catalog.products p
   set category = 'Homeopathic Mother Tinctures', taxonomy_category_id = 'sub_ph2_homeopathy_homeopathic_mother_tinctures', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(mother tincture)\y';

update catalog.products p
   set category = 'Homeopathic Biochemic Salts', taxonomy_category_id = 'sub_ph2_homeopathy_homeopathic_biochemic_salts', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(biochemic)\y';

update catalog.products p
   set category = 'Homeopathic Dilutions', taxonomy_category_id = 'sub_ph2_homeopathy_homeopathic_dilutions', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(homeopath)';

update catalog.products p
   set category = 'Siddha Medicine', taxonomy_category_id = 'sub_ph2_siddha_unani_siddha_medicine', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(siddha)\y';

update catalog.products p
   set category = 'Unani Medicine', taxonomy_category_id = 'sub_ph2_siddha_unani_unani_medicine', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yunani\y';

update catalog.products p
   set category = 'OTC Herbal Soap', taxonomy_category_id = 'sub_ph2_otc_wellness_otc_herbal_soap', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(herbal soap)\y';

update catalog.products p
   set category = 'Pain Relief Balm', taxonomy_category_id = 'sub_ph2_otc_wellness_pain_relief_balm', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(pain relief balm|balm)\y';

update catalog.products p
   set category = 'Pain Relief Spray', taxonomy_category_id = 'sub_ph2_otc_wellness_pain_relief_spray', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(pain relief spray)\y';

update catalog.products p
   set category = 'Antacid Liquid', taxonomy_category_id = 'sub_ph2_otc_wellness_antacid_liquid', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(antacid liquid|digestive liquid)\y';

update catalog.products p
   set category = 'OTC Herbal Toothpaste', taxonomy_category_id = 'sub_ph2_otc_wellness_otc_herbal_toothpaste', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(toothpaste)\y';

update catalog.products p
   set category = 'Whey Protein Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_whey_protein_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(whey|protein (isolate|powder|supplement)|protein shake)\y';

update catalog.products p
   set category = 'Mass Gainer Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_mass_gainer_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(mass gainer)\y';

update catalog.products p
   set category = 'Whey Protein Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_whey_protein_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(complan|horlicks|protinex|health drink|nutrition (drink|powder))\y';

update catalog.products p
   set category = 'Amino Acid Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_amino_acid_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(amino acid|bcaa)\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(multivitamin|multivit)\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yvitamin c\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yvitamin d3?\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(calcium|magnesium)\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(omega-?3|fish oil)\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\ycollagen\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\yprobiotic\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(gummies?)\y';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(ashwagandha|biotin|tulsi|immunity)\y';

update catalog.products p
   set category = 'Blood Pressure Monitor', taxonomy_category_id = 'sub_ph2_medical_devices_blood_pressure_monitor', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.name ~* '\y(weighting? scale)\y';

-- legacy label rules (only for listings no name rule placed)
update catalog.products p
   set category = 'Adult Diapers', taxonomy_category_id = 'sub_ph2_surgical_consumables_adult_diapers', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Adult Diapers';

update catalog.products p
   set category = 'Ayurvedic Medicated Oil', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_medicated_oil', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Ayurvedic Oils';

update catalog.products p
   set category = 'Ayurvedic Churna', taxonomy_category_id = 'sub_ph2_ayurvedic_ayurvedic_churna', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Ayurvedic Tablets';

update catalog.products p
   set category = 'Pediatric Fever Drops', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_fever_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Baby Medicines';

update catalog.products p
   set category = 'Pediatric Fever Drops', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_fever_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Baby Medicines — Annai Pharmacy';

update catalog.products p
   set category = 'Adhesive Bandages', taxonomy_category_id = 'sub_ph2_first_aid_adhesive_bandages', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Bandages & Plasters';

update catalog.products p
   set category = 'Whey Protein Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_whey_protein_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Health Mixes';

update catalog.products p
   set category = 'Fever Analgesics', taxonomy_category_id = 'sub_ph2_general_medicine_fever_analgesics', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Paracetamol';

update catalog.products p
   set category = 'Blood Pressure Monitor', taxonomy_category_id = 'sub_ph2_medical_devices_blood_pressure_monitor', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'BP Monitors';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Multivitamins';

update catalog.products p
   set category = 'Knee Cap Support', taxonomy_category_id = 'sub_ph2_orthopedic_supports_knee_cap_support', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Support & Braces';

update catalog.products p
   set category = 'Pediatric Fever Drops', taxonomy_category_id = 'sub_ph2_pediatric_care_pediatric_fever_drops', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Baby Nutrition';

update catalog.products p
   set category = 'Whey Protein Supplement', taxonomy_category_id = 'sub_ph2_clinical_nutrition_whey_protein_supplement', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Protein Shakes';

update catalog.products p
   set category = 'Dermatological Sunscreen', taxonomy_category_id = 'sub_ph2_dermatology_dermatological_sunscreen', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = '✨ Korean Skincare';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = '💊 Immunity Gummies';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = '🧴 Pharma Wellness Corner';

update catalog.products p
   set category = 'Adhesive Bandages', taxonomy_category_id = 'sub_ph2_first_aid_adhesive_bandages', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = '🩹 First Aid SOS';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'ph-wellness';

update catalog.products p
   set category = 'Adhesive Bandages', taxonomy_category_id = 'sub_ph2_first_aid_adhesive_bandages', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'ph-sos';

update catalog.products p
   set category = 'Dermatological Sunscreen', taxonomy_category_id = 'sub_ph2_dermatology_dermatological_sunscreen', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'ph-beauty';

update catalog.products p
   set category = 'Prescription Multivitamins', taxonomy_category_id = 'sub_ph2_general_medicine_prescription_multivitamins', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Vitamins & Supplements';

update catalog.products p
   set category = 'Antiseptic Liquid', taxonomy_category_id = 'sub_ph2_first_aid_antiseptic_liquid', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Personal Care';

update catalog.products p
   set category = 'Fever Analgesics', taxonomy_category_id = 'sub_ph2_general_medicine_fever_analgesics', updated_at = now()
 where p.app = 'PHARMA'::app_brand and p.deleted_at is null
   and p.taxonomy_category_id is null
   and p.category = 'Medicines & Rx';

-- ============================================================ 7. re-map every PHARMA store
-- The store's category chip is its Pharmacy Format; the legacy cat_devices / cat_medicines pointers
-- are replaced by the matching format leaf.
update directory.stores s
   set seller_category_id = m.format_id, categories = array[m.format_name]::text[], updated_at = now()
  from (values
    ('CareFirst Meds', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('City Medico', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('Faazio Health Pharmacy', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('GreenLeaf Chemists', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('MediTrust Pharmacy', 'sub_ph2_pharmacy_format_ent_eye_dental_specialty_pharmacy', 'ENT Eye Dental Specialty Pharmacy'),
    ('Wellness Plus Pharmacy', 'sub_ph2_pharmacy_format_ent_eye_dental_specialty_pharmacy', 'ENT Eye Dental Specialty Pharmacy'),
    ('Annai Pharmacy', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('Maruthi Medicals', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('Sri Venkateswara Pharmacy', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy'),
    ('Vasan Medicals', 'sub_ph2_pharmacy_format_general_allopathic_pharmacy', 'General Allopathic Pharmacy')
  ) as m(store_name, format_id, format_name)
 where s.app = 'PHARMA'::app_brand and s.name = m.store_name
   and (s.seller_category_id, s.categories) is distinct from (m.format_id, array[m.format_name]::text[]);

-- ============================================================ 8. no live listing may point at a retired node
update catalog.products p
   set taxonomy_category_id = null, updated_at = now()
  from taxonomy.categories c
 where p.app = 'PHARMA'::app_brand and p.taxonomy_category_id = c.id
   and c.app = 'PHARMA' and c.deleted_at is not null;

commit;
