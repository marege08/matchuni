// Presentazione dei campi della vista Pro.
//
// config-filtri.js resta com'è (lo genera tools/genera_config_filtri.py dal
// database): qui si decide solo come i campi si mostrano.
//  - Gruppi per domanda da studente, il lavoro per primo, al posto delle
//    sezioni del questionario AlmaLaurea.
//  - Nomi corti; il testo ufficiale resta nel tooltip e nel file Excel.
//  - Opzioni nell'ordine della scheda AlmaLaurea (ordine-opzioni.js), non in
//    ordine alfabetico: le scale vanno da «Decisamente sì» a «Decisamente no».
//  - Le righe che il parser ha attaccato alla domanda precedente (per esempio
//    «Hanno utilizzato le aule (%)» sotto i rapporti con gli studenti) tornano
//    alla domanda a cui appartengono, con la loro categoria per la ricerca nel
//    database.
//  - Il formato di ogni valore: euro, percentuale, media con la sua unità.

import { CONFIG_FILTRI as UFFICIALE } from './config-filtri.js';
import { ORDINE_FOGLIO } from './ordine-opzioni.js';

/** Gruppi nell'ordine in cui compaiono, ciascuno con i suoi campi in ordine. */
const GRUPPI = [
  ['Trovano lavoro?', [
    'tasso_di_occupazione',
    'condizione_occupazionale',
    'occupati_tempi_di_ingresso_nel_mercato_del_lavoro_medie_in_mesi',
    'occupati_condizione_occupazionale_alla_laurea',
    'ricerca_del_lavoro',
    'esperienze_di_lavoro_post_laurea',
    'condizione_occupazionale_e_formativa',
    'numero_di_occupati',
  ]],
  ['Quanto guadagnano e con che contratto', [
    'retribuzione_mensile_netta_medie_in_euro',
    'tipologia_dell_attivita_lavorativa',
  ]],
  ['Che lavoro fanno', [
    'efficacia_della_laurea_nel_lavoro_svolto',
    'utilizzo_delle_competenze_acquisite_con_la_laurea',
    'richiesta_della_laurea_per_l_attivita_lavorativa',
    'adeguatezza_della_formazione_professionale_acquisita_all_universita',
    'professione_svolta',
    'settore_di_attivita',
    'ramo_di_attivita_economica',
    'area_geografica_di_lavoro',
    'ripartizione_geografica_di_lavoro',
    'laureati_che_proseguono_il_lavoro_iniziato_prima_della_laurea_hanno_notato_un_mi',
    'laureati_che_proseguono_il_lavoro_iniziato_prima_della_laurea_e_che_hanno_notato',
  ]],
  ['Dopo la laurea: magistrale e formazione', [
    'intendono_proseguire_gli_studi_dopo_il_conseguimento_del_titolo',
    'non_intendono_proseguire',
    'laurea_magistrale_biennale',
    'laurea_di_primo_livello',
    'laurea_magistrale_a_ciclo_unico',
    'altra_laurea_di_primo_livello',
    'altra_laurea_magistrale_biennale',
    'altra_laurea_magistrale_a_ciclo_unico',
    'master_universitario',
    'altro_tipo_di_master_o_corso_di_perfezionamento',
    'dottorato_di_ricerca',
    'scuola_di_specializzazione_post_laurea',
    'tirocinio_praticantato',
    'attivita_sostenuta_da_borsa_o_assegno_di_studio',
    'altre_attivita_di_qualificazione_professionale',
    'altro_titolo_equiparato_alla_laurea',
    'ateneo_a_cui_intendono_iscriversi_per_100_che_intendono_iscriversi_ad_una_laurea',
    'motivo_principale_dell_iscrizione_ad_un_corso_di_laurea_magistrale_biennale_per',
    'iscrizione_dopo_la_laurea_di_primo_livello_ad_un_altro_corso_di_laurea',
    'motivi_dell_iscrizione_ad_un_corso_di_laurea_di_secondo_livello',
    'motivi_della_non_iscrizione_ad_un_altro_corso_di_laurea',
    'natura_della_laurea_di_secondo_livello_rispetto_alla_laurea_di_primo_livello',
    'hanno_partecipato_ad_almeno_un_attivita_di_formazione_post_laurea',
    'attivita_di_formazione_post_laurea_conclusa_in_corso_per_attivita',
  ]],
  ['Si laureano in tempo?', [
    'regolarita_negli_studi',
    'voto_di_laurea',
    'eta_alla_laurea',
    'eta_all_immatricolazione',
  ]],
  ["Com'è studiarci", [
    'sono_complessivamente_soddisfatti_del_corso_di_laurea',
    'si_iscriverebbero_di_nuovo_all_universita',
    'sono_soddisfatti_dei_rapporti_con_i_docenti_in_generale',
    'sono_complessivamente_soddisfatti_delle_attivita_didattiche_lezioni_esercitazion',
    'hanno_ritenuto_il_carico_di_studio_degli_insegnamenti_adeguato_alla_durata_del_c',
    'hanno_ritenuto_l_organizzazione_degli_esami_appelli_orari_informazioni_prenotazi',
    'i_risultati_degli_esami_hanno_rispecchiato_l_effettiva_preparazione',
    'hanno_ritenuto_adeguato_il_materiale_didattico_indicato_o_fornito_per_la_prepara',
    'sono_soddisfatti_dei_rapporti_con_gli_studenti',
    'sono_soddisfatti_dei_rapporti_con_i_collaboratori_dei_docenti',
    'sono_soddisfatti_del_rapporto_con_il_tutor_per_100_che_sono_stati_seguiti_da_un',
    'hanno_ritenuto_adeguata_la_supervisione_della_prova_finale_per_100_per_cui_era_p',
    'hanno_frequentato_regolarmente',
    'hanno_alloggiato_a_meno_di_un_ora_di_viaggio_dalla_sede_degli_studi',
  ]],
  ['Aule e servizi', [
    'valutazione_delle_aule_per_100_fruitori',
    'valutazione_delle_postazioni_informatiche_per_100_fruitori',
    'valutazione_dei_servizi_di_biblioteca_prestito_consultazione_orari_di_apertura_p',
    'valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori',
    'valutazione_delle_attrezzature_per_le_altre_attivita_didattiche_laboratori_attiv',
    'sono_soddisfatti_dei_servizi_delle_segreterie_studenti_per_100_fruitori',
    'sono_soddisfatti_dei_servizi_amministrativi_online_per_100_fruitori',
    'sono_soddisfatti_dei_servizi_bibliotecari_online_per_100_fruitori',
    'sono_soddisfatti_dei_servizi_di_prenotazione_online_di_strutture_fisiche_per_100',
    'sono_soddisfatti_dei_corsi_integrativi_laboratori_online_per_100_fruitori',
    'sono_soddisfatti_della_fruizione_dei_software_virtual_machine_per_100_fruitori',
    'sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent',
    'sono_soddisfatti_dell_organizzazione_dell_ufficio_servizi_job_placement_per_100',
    'sono_soddisfatti_dei_servizi_di_sostegno_alla_ricerca_del_lavoro_per_100_fruitor',
    'sono_soddisfatti_delle_iniziative_formative_di_orientamento_al_lavoro_per_100_fr',
    'sono_soddisfatti_dei_servizi_di_orientamento_allo_studio_post_laurea_per_100_fru',
  ]],
  ['Estero, tirocini e competenze', [
    'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e',
    'sono_soddisfatti_del_supporto_fornito_dall_universita_per_l_esperienza_di_studio',
    'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol',
    'sono_soddisfatti_del_supporto_fornito_dall_universita_per_il_tirocinio_curricula',
    'lingue_straniere_conoscenza_almeno_b2',
    'strumenti_informatici_livello_di_conoscenza_almeno_buona',
  ]],
  ['Chi ci studia', [
    'genere',
    'residenza',
    'hanno_conseguito_il_diploma',
    'diploma',
    'titolo_di_studio_dei_genitori',
    'classe_sociale',
    'motivazioni_molto_importanti_nella_scelta_del_corso_di_laurea',
    'motivazione_principale_nella_scelta_di_un_corso_completamente_in_teledidattica_p',
    'hanno_precedenti_esperienze_universitarie',
    'nessuna_precedente_esperienza_universitaria',
    'portate_a_termine',
    'non_portate_a_termine',
    'titolo_universitario_precedente_all_iscrizione_alla_laurea_magistrale',
    'ateneo_di_conseguimento_del_precedente_titolo_universitario_per_100_che_hanno_un',
    'gruppo_disciplinare_del_precedente_titolo_universitario_per_100_che_hanno_un_pre',
    'regolarita_negli_studi_del_precedente_titolo_universitario_per_100_che_hanno_un',
  ]],
  ['Lavorano mentre studiano?', [
    'hanno_avuto_esperienze_di_lavoro',
    'lavoratori_studenti',
    'lavoro_a_tempo_parziale',
    'lavoro_occasionale_saltuario_stagionale',
    'altre_esperienze_di_lavoro_con_continuita_a_tempo_pieno',
    'nessuna_esperienza_di_lavoro',
    'hanno_ritenuto_difficile_conciliare_studio_e_lavoro_per_100_che_hanno_avuto_espe',
  ]],
  ['Che lavoro cercano', [
    'aspetti_ritenuti_rilevanti_nella_ricerca_del_lavoro_decisamente_si',
    'contratto',
    'orario_modalita_lavorativa',
    'sono_interessati_a_lavorare_nei_seguenti_settori_decisamente_si',
    'disponibilita_a_lavorare_nelle_seguenti_aree_geografiche_decisamente_si',
    'disponibilita_ad_effettuare_trasferte_di_lavoro',
    'disponibilita_ad_accettare_lavori_non_attinenti_al_proprio_titolo_di_studio',
  ]],
];

/** Nome corto di ogni campo; quello ufficiale resta nel tooltip. */
const NOMI = {
  tasso_di_occupazione: 'Tasso di occupazione',
  condizione_occupazionale: 'Lavorano, cercano o no',
  occupati_tempi_di_ingresso_nel_mercato_del_lavoro_medie_in_mesi: 'Quanto ci mettono a trovare lavoro',
  occupati_condizione_occupazionale_alla_laurea: 'Lavoravano già prima della laurea?',
  ricerca_del_lavoro: 'Chi non lavora: cerca o no',
  esperienze_di_lavoro_post_laurea: 'Chi non lavora: ha mai lavorato?',
  condizione_occupazionale_e_formativa: 'Lavoro e magistrale',
  numero_di_occupati: 'Numero di occupati',
  retribuzione_mensile_netta_medie_in_euro: 'Stipendio netto al mese',
  tipologia_dell_attivita_lavorativa: 'Contratto, part-time e smart working',
  efficacia_della_laurea_nel_lavoro_svolto: 'La laurea serve nel lavoro?',
  utilizzo_delle_competenze_acquisite_con_la_laurea: 'Usano quello che hanno studiato?',
  richiesta_della_laurea_per_l_attivita_lavorativa: 'Il lavoro chiede la laurea?',
  adeguatezza_della_formazione_professionale_acquisita_all_universita: 'Preparati per il lavoro?',
  professione_svolta: 'Che professione fanno',
  settore_di_attivita: 'Pubblico o privato',
  ramo_di_attivita_economica: 'In che settore',
  area_geografica_di_lavoro: 'Dove lavorano',
  ripartizione_geografica_di_lavoro: 'Dove lavorano (ripartizione)',
  laureati_che_proseguono_il_lavoro_iniziato_prima_della_laurea_hanno_notato_un_mi: 'Chi lavorava già: la laurea ha aiutato?',
  laureati_che_proseguono_il_lavoro_iniziato_prima_della_laurea_e_che_hanno_notato: 'Chi lavorava già: cosa è migliorato',
  intendono_proseguire_gli_studi_dopo_il_conseguimento_del_titolo: 'Vogliono continuare a studiare',
  non_intendono_proseguire: 'Non vogliono continuare',
  laurea_magistrale_biennale: 'Vogliono fare: magistrale',
  laurea_di_primo_livello: 'Vogliono fare: triennale',
  laurea_magistrale_a_ciclo_unico: 'Vogliono fare: ciclo unico',
  altra_laurea_di_primo_livello: "Vogliono fare: un'altra triennale",
  altra_laurea_magistrale_biennale: "Vogliono fare: un'altra magistrale",
  altra_laurea_magistrale_a_ciclo_unico: 'Vogliono fare: un altro ciclo unico',
  master_universitario: 'Vogliono fare: master',
  altro_tipo_di_master_o_corso_di_perfezionamento: 'Vogliono fare: altro master o perfezionamento',
  dottorato_di_ricerca: 'Vogliono fare: dottorato',
  scuola_di_specializzazione_post_laurea: 'Vogliono fare: specializzazione',
  tirocinio_praticantato: 'Vogliono fare: tirocinio o praticantato',
  attivita_sostenuta_da_borsa_o_assegno_di_studio: 'Vogliono fare: attività con borsa',
  altre_attivita_di_qualificazione_professionale: 'Vogliono fare: altra formazione professionale',
  altro_titolo_equiparato_alla_laurea: 'Vogliono fare: titolo equiparato alla laurea',
  ateneo_a_cui_intendono_iscriversi_per_100_che_intendono_iscriversi_ad_una_laurea: 'Dove vogliono fare la magistrale',
  motivo_principale_dell_iscrizione_ad_un_corso_di_laurea_magistrale_biennale_per: 'Perché vogliono fare la magistrale',
  iscrizione_dopo_la_laurea_di_primo_livello_ad_un_altro_corso_di_laurea: 'Dopo la triennale: si sono iscritti?',
  motivi_dell_iscrizione_ad_un_corso_di_laurea_di_secondo_livello: 'Perché si sono iscritti alla magistrale',
  motivi_della_non_iscrizione_ad_un_altro_corso_di_laurea: 'Perché non si sono iscritti',
  natura_della_laurea_di_secondo_livello_rispetto_alla_laurea_di_primo_livello: 'Magistrale nello stesso campo?',
  hanno_partecipato_ad_almeno_un_attivita_di_formazione_post_laurea: 'Formazione dopo la laurea',
  attivita_di_formazione_post_laurea_conclusa_in_corso_per_attivita: 'Che formazione dopo la laurea',
  regolarita_negli_studi: 'In corso o fuori corso',
  voto_di_laurea: 'Voto di laurea',
  eta_alla_laurea: 'Età alla laurea',
  eta_all_immatricolazione: "Età all'iscrizione",
  sono_complessivamente_soddisfatti_del_corso_di_laurea: 'Soddisfatti del corso',
  si_iscriverebbero_di_nuovo_all_universita: 'Lo rifarebbero?',
  sono_soddisfatti_dei_rapporti_con_i_docenti_in_generale: 'Rapporto con i docenti',
  sono_complessivamente_soddisfatti_delle_attivita_didattiche_lezioni_esercitazion: 'Lezioni ed esercitazioni',
  hanno_ritenuto_il_carico_di_studio_degli_insegnamenti_adeguato_alla_durata_del_c: 'Carico di studio giusto?',
  hanno_ritenuto_l_organizzazione_degli_esami_appelli_orari_informazioni_prenotazi: 'Organizzazione degli esami',
  i_risultati_degli_esami_hanno_rispecchiato_l_effettiva_preparazione: 'Voti giusti rispetto alla preparazione?',
  hanno_ritenuto_adeguato_il_materiale_didattico_indicato_o_fornito_per_la_prepara: 'Materiale didattico adeguato?',
  sono_soddisfatti_dei_rapporti_con_gli_studenti: 'Rapporti con gli altri studenti',
  sono_soddisfatti_dei_rapporti_con_i_collaboratori_dei_docenti: 'Rapporto con assistenti e collaboratori',
  sono_soddisfatti_del_rapporto_con_il_tutor_per_100_che_sono_stati_seguiti_da_un: 'Tutor',
  hanno_ritenuto_adeguata_la_supervisione_della_prova_finale_per_100_per_cui_era_p: 'Tesi: supervisione e tempi',
  hanno_frequentato_regolarmente: 'Frequenza alle lezioni',
  hanno_alloggiato_a_meno_di_un_ora_di_viaggio_dalla_sede_degli_studi: 'Abitavano vicino alla sede?',
  valutazione_delle_aule_per_100_fruitori: 'Aule',
  valutazione_delle_postazioni_informatiche_per_100_fruitori: 'Postazioni informatiche',
  valutazione_dei_servizi_di_biblioteca_prestito_consultazione_orari_di_apertura_p: 'Biblioteca',
  valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori: 'Spazi per studiare',
  valutazione_delle_attrezzature_per_le_altre_attivita_didattiche_laboratori_attiv: 'Laboratori e attrezzature',
  sono_soddisfatti_dei_servizi_delle_segreterie_studenti_per_100_fruitori: 'Segreteria studenti',
  sono_soddisfatti_dei_servizi_amministrativi_online_per_100_fruitori: 'Servizi amministrativi online',
  sono_soddisfatti_dei_servizi_bibliotecari_online_per_100_fruitori: 'Biblioteca online',
  sono_soddisfatti_dei_servizi_di_prenotazione_online_di_strutture_fisiche_per_100: 'Prenotazione online degli spazi',
  sono_soddisfatti_dei_corsi_integrativi_laboratori_online_per_100_fruitori: 'Corsi e laboratori online',
  sono_soddisfatti_della_fruizione_dei_software_virtual_machine_per_100_fruitori: 'Software e macchine virtuali',
  sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent: 'Forum online con i docenti',
  sono_soddisfatti_dell_organizzazione_dell_ufficio_servizi_job_placement_per_100: 'Ufficio job placement',
  sono_soddisfatti_dei_servizi_di_sostegno_alla_ricerca_del_lavoro_per_100_fruitor: 'Aiuto a cercare lavoro',
  sono_soddisfatti_delle_iniziative_formative_di_orientamento_al_lavoro_per_100_fr: 'Orientamento al lavoro',
  sono_soddisfatti_dei_servizi_di_orientamento_allo_studio_post_laurea_per_100_fru: 'Orientamento dopo la laurea',
  sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e: "Studio all'estero",
  sono_soddisfatti_del_supporto_fornito_dall_universita_per_l_esperienza_di_studio: "Supporto dell'ateneo per l'estero",
  sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol: 'Tirocinio',
  sono_soddisfatti_del_supporto_fornito_dall_universita_per_il_tirocinio_curricula: "Supporto dell'ateneo per il tirocinio",
  lingue_straniere_conoscenza_almeno_b2: 'Lingue straniere (almeno B2)',
  strumenti_informatici_livello_di_conoscenza_almeno_buona: 'Competenze informatiche',
  genere: 'Uomini e donne',
  residenza: 'Da dove vengono',
  hanno_conseguito_il_diploma: 'Dove hanno preso il diploma',
  diploma: 'Che diploma hanno',
  titolo_di_studio_dei_genitori: 'Genitori laureati?',
  classe_sociale: 'Classe sociale',
  motivazioni_molto_importanti_nella_scelta_del_corso_di_laurea: 'Perché hanno scelto il corso',
  motivazione_principale_nella_scelta_di_un_corso_completamente_in_teledidattica_p: 'Perché un corso online',
  hanno_precedenti_esperienze_universitarie: "Avevano già fatto l'università",
  nessuna_precedente_esperienza_universitaria: "Prima volta all'università",
  portate_a_termine: 'Università precedente finita',
  non_portate_a_termine: 'Università precedente lasciata',
  titolo_universitario_precedente_all_iscrizione_alla_laurea_magistrale: 'Da che laurea arrivano',
  ateneo_di_conseguimento_del_precedente_titolo_universitario_per_100_che_hanno_un: 'Dove hanno fatto la triennale',
  gruppo_disciplinare_del_precedente_titolo_universitario_per_100_che_hanno_un_pre: 'Triennale nello stesso campo?',
  regolarita_negli_studi_del_precedente_titolo_universitario_per_100_che_hanno_un: 'Triennale finita in tempo?',
  hanno_avuto_esperienze_di_lavoro: 'Hanno lavorato durante gli studi',
  lavoratori_studenti: 'Lavoratori-studenti',
  lavoro_a_tempo_parziale: 'Lavoro part-time',
  lavoro_occasionale_saltuario_stagionale: 'Lavoretti occasionali o stagionali',
  altre_esperienze_di_lavoro_con_continuita_a_tempo_pieno: 'Altro lavoro fisso a tempo pieno',
  nessuna_esperienza_di_lavoro: 'Mai lavorato durante gli studi',
  hanno_ritenuto_difficile_conciliare_studio_e_lavoro_per_100_che_hanno_avuto_espe: 'Difficile studiare e lavorare?',
  aspetti_ritenuti_rilevanti_nella_ricerca_del_lavoro_decisamente_si: 'Cosa conta nel lavoro',
  contratto: 'Contratto che cercano',
  orario_modalita_lavorativa: 'Orario che cercano',
  sono_interessati_a_lavorare_nei_seguenti_settori_decisamente_si: 'Pubblico o privato: cosa preferiscono',
  disponibilita_a_lavorare_nelle_seguenti_aree_geografiche_decisamente_si: 'Dove sono disposti a lavorare',
  disponibilita_ad_effettuare_trasferte_di_lavoro: 'Disposti a trasferte o a trasferirsi?',
  disponibilita_ad_accettare_lavori_non_attinenti_al_proprio_titolo_di_studio: 'Lavori fuori dal loro campo?',
};

/** Parole che uno studente cerca e che il nome non contiene. */
const PAROLE = {
  tasso_di_occupazione: 'lavoro lavorano occupati disoccupati disoccupazione',
  condizione_occupazionale: 'lavoro disoccupati',
  occupati_tempi_di_ingresso_nel_mercato_del_lavoro_medie_in_mesi: 'tempo primo lavoro mesi',
  retribuzione_mensile_netta_medie_in_euro: 'stipendio soldi guadagno guadagnano paga euro retribuzione',
  tipologia_dell_attivita_lavorativa: 'indeterminato determinato ore precario',
  efficacia_della_laurea_nel_lavoro_svolto: 'utile soddisfazione lavoro',
  area_geografica_di_lavoro: 'nord sud estero centro',
  ripartizione_geografica_di_lavoro: 'nord sud estero centro',
  regolarita_negli_studi: 'ritardo durata anni fuoricorso',
  voto_di_laurea: 'media esami lode',
  hanno_frequentato_regolarmente: 'erasmus estero borse di studio presenza',
  sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e: 'erasmus',
  sono_soddisfatti_del_supporto_fornito_dall_universita_per_l_esperienza_di_studio: 'erasmus',
  sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol: 'stage',
  si_iscriverebbero_di_nuovo_all_universita: 'rifarebbero pentiti consiglierebbero',
  sono_complessivamente_soddisfatti_del_corso_di_laurea: 'soddisfazione giudizio',
  genere: 'ragazze ragazzi femmine maschi',
  residenza: 'fuorisede fuori sede stranieri provincia regione',
  classe_sociale: 'famiglia ricchi reddito',
  titolo_di_studio_dei_genitori: 'famiglia',
  diploma: 'liceo tecnico professionale voto maturità',
  lingue_straniere_conoscenza_almeno_b2: 'inglese francese spagnolo tedesco',
  strumenti_informatici_livello_di_conoscenza_almeno_buona: 'programmazione computer',
  hanno_alloggiato_a_meno_di_un_ora_di_viaggio_dalla_sede_degli_studi: 'fuorisede pendolari casa',
  hanno_ritenuto_adeguata_la_supervisione_della_prova_finale_per_100_per_cui_era_p: 'relatore',
};

// Righe attaccate dal parser alla domanda precedente: [da, inizio del testo, a].
// L'ordine delle schede nel database lo mostra (la riga «Hanno utilizzato le
// aule» viene subito prima della valutazione delle aule). Ognuna va in testa
// alla domanda giusta, come nella scheda.
const SPOSTA = [
  ['hanno_ritenuto_il_carico_di_studio_degli_insegnamenti_adeguato_alla_durata_del_c', 'Era prevista la supervisione', 'hanno_ritenuto_adeguata_la_supervisione_della_prova_finale_per_100_per_cui_era_p'],
  ['sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol', 'Tempo impiegato per la tesi', 'hanno_ritenuto_adeguata_la_supervisione_della_prova_finale_per_100_per_cui_era_p'],
  ['sono_soddisfatti_dei_rapporti_con_i_collaboratori_dei_docenti', 'Sono stati seguiti da un tutor', 'sono_soddisfatti_del_rapporto_con_il_tutor_per_100_che_sono_stati_seguiti_da_un'],
  ['sono_soddisfatti_dei_rapporti_con_gli_studenti', 'Hanno utilizzato le aule', 'valutazione_delle_aule_per_100_fruitori'],
  ['valutazione_delle_aule_per_100_fruitori', 'Hanno utilizzato le postazioni informatiche', 'valutazione_delle_postazioni_informatiche_per_100_fruitori'],
  ['valutazione_delle_aule_per_100_fruitori', 'Non le hanno utilizzate nonostante', 'valutazione_delle_postazioni_informatiche_per_100_fruitori'],
  ['valutazione_delle_aule_per_100_fruitori', 'Non le hanno utilizzate in quanto', 'valutazione_delle_postazioni_informatiche_per_100_fruitori'],
  ['valutazione_delle_postazioni_informatiche_per_100_fruitori', 'Hanno utilizzato i servizi di biblioteca', 'valutazione_dei_servizi_di_biblioteca_prestito_consultazione_orari_di_apertura_p'],
  ['valutazione_dei_servizi_di_biblioteca_prestito_consultazione_orari_di_apertura_p', 'Hanno utilizzato i servizi bibliotecari online', 'sono_soddisfatti_dei_servizi_bibliotecari_online_per_100_fruitori'],
  ['sono_soddisfatti_dei_servizi_bibliotecari_online_per_100_fruitori', 'Hanno utilizzato le attrezzature', 'valutazione_delle_attrezzature_per_le_altre_attivita_didattiche_laboratori_attiv'],
  ['valutazione_delle_attrezzature_per_le_altre_attivita_didattiche_laboratori_attiv', 'Hanno usufruito dei corsi integrativi', 'sono_soddisfatti_dei_corsi_integrativi_laboratori_online_per_100_fruitori'],
  ['sono_soddisfatti_dei_corsi_integrativi_laboratori_online_per_100_fruitori', 'Hanno avuto accesso a software', 'sono_soddisfatti_della_fruizione_dei_software_virtual_machine_per_100_fruitori'],
  ['sono_soddisfatti_della_fruizione_dei_software_virtual_machine_per_100_fruitori', 'Hanno usufruito dei servizi di forum', 'sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent'],
  ['sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent', 'Hanno utilizzato gli spazi dedicati', 'valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori'],
  ['sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent', 'Non li hanno utilizzati nonostante', 'valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori'],
  ['sono_soddisfatti_dei_servizi_di_forum_spazi_di_condivisione_on_line_con_i_docent', 'Non li hanno utilizzati in quanto', 'valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori'],
  ['valutazione_degli_spazi_dedicati_allo_studio_individuale_per_100_fruitori', 'Hanno utilizzato i servizi di prenotazione', 'sono_soddisfatti_dei_servizi_di_prenotazione_online_di_strutture_fisiche_per_100'],
  ['sono_soddisfatti_dei_servizi_di_prenotazione_online_di_strutture_fisiche_per_100', 'Hanno usufruito dei servizi di orientamento allo studio', 'sono_soddisfatti_dei_servizi_di_orientamento_allo_studio_post_laurea_per_100_fru'],
  ['sono_soddisfatti_dei_servizi_di_orientamento_allo_studio_post_laurea_per_100_fru', 'Hanno usufruito di iniziative formative', 'sono_soddisfatti_delle_iniziative_formative_di_orientamento_al_lavoro_per_100_fr'],
  ['sono_soddisfatti_delle_iniziative_formative_di_orientamento_al_lavoro_per_100_fr', 'Hanno usufruito dei servizi di sostegno', 'sono_soddisfatti_dei_servizi_di_sostegno_alla_ricerca_del_lavoro_per_100_fruitor'],
  ['sono_soddisfatti_dei_servizi_di_sostegno_alla_ricerca_del_lavoro_per_100_fruitor', "Hanno usufruito dell'ufficio/servizi job placement", 'sono_soddisfatti_dell_organizzazione_dell_ufficio_servizi_job_placement_per_100'],
  ['sono_soddisfatti_dell_organizzazione_dell_ufficio_servizi_job_placement_per_100', 'Hanno usufruito dei servizi delle segreterie', 'sono_soddisfatti_dei_servizi_delle_segreterie_studenti_per_100_fruitori'],
  ['sono_soddisfatti_dei_servizi_delle_segreterie_studenti_per_100_fruitori', 'Hanno usufruito dei servizi amministrativi online', 'sono_soddisfatti_dei_servizi_amministrativi_online_per_100_fruitori'],
  ['hanno_frequentato_regolarmente', 'Hanno svolto periodi di studio all’estero durante', 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', 'Hanno svolto periodi di studio all’estero riconosciuti dal', 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', 'Hanno svolto periodi di studio all’estero riconosciuti solo', 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', 'Con Erasmus', 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', 'Altra esperienza riconosciuta', 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', "1 o più esami all'estero", 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['hanno_frequentato_regolarmente', "Hanno preparato all'estero", 'sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e'],
  ['sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e', 'Hanno svolto tirocini formativi curriculari o lavoro riconosciuti dal', 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol'],
  ['sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e', 'Hanno svolto tirocini formativi curriculari o lavoro riconosciuti solo', 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol'],
  ['sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e', "Tirocini curriculari organizzati dal corso e svolti presso", 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol'],
  ['sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e', "Tirocini curriculari organizzati dal corso e svolti al di fuori", 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol'],
  ['sono_soddisfatti_dell_esperienza_di_studio_all_estero_per_100_che_hanno_svolto_e', 'Attività di lavoro successivamente', 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol'],
  ['eta_all_immatricolazione', 'Punteggio degli esami', 'voto_di_laurea'],
  ['eta_alla_laurea', 'Cittadini stranieri', 'residenza'],
];

/** Campi in cui la media va prima della distribuzione: è il numero che si cerca. */
const MEDIA_IN_TESTA = new Set(['voto_di_laurea', 'eta_alla_laurea', 'regolarita_negli_studi', 'diploma']);

/** Nomi corti di opzioni lunghe; le altre perdono solo l'unità, che il valore già mostra. */
const NOMI_OPZIONE = {
  'Voto di laurea (medie, in 110-mi)': 'Voto medio',
  'Punteggio degli esami (medie, in 30-mi)': 'Media degli esami',
  'Età alla laurea (medie, in anni)': 'Età media',
  'Durata degli studi (medie, in anni)': 'Durata media',
  'Ritardo alla laurea (medie, in anni)': 'Ritardo medio',
  'Indice di ritardo (rapporto fra ritardo e durata normale del corso)': 'Indice di ritardo (ritardo / durata del corso)',
  'Voto di diploma (medie, in 100-mi)': 'Voto medio di diploma',
  'Laureati che non lavoravano alla laurea: retribuzione mensile netta (medie, in euro)': 'Chi non lavorava già alla laurea',
  'Laureati che non lavoravano alla laurea: tasso di occupazione': 'Chi non lavorava già alla laurea',
  'Quota che non lavora, non cerca ma è impegnata in un corso universitario/praticantato (%)': 'Non lavorano perché studiano o fanno pratica',
  'Tempo dalla laurea al reperimento del primo lavoro': 'Dalla laurea al primo lavoro (totale)',
  "Tempo dalla laurea all'inizio della ricerca del primo lavoro": 'Dalla laurea a quando iniziano a cercare',
  "Tempo dall'inizio della ricerca al reperimento del primo lavoro": 'Da quando cercano al primo lavoro',
  'Numero di ore settimanali di lavoro (medie)': 'Ore di lavoro a settimana',
};

/**
 * Testo da mostrare per un'opzione.
 * @param {string} indicatore - Testo ufficiale.
 * @returns {string} Testo corto.
 */
export function nomeOpzione(indicatore) {
  // Via anche la nota «(per 100 che …)»: il nome della domanda la dice già, il tooltip la tiene.
  return NOMI_OPZIONE[indicatore] ?? indicatore.replace(/\s*\((?:medie[^)]*|%|per 100 [^)]*)\)\s*$/, '');
}

/**
 * Unità di un valore, dedotta dal testo dell'opzione e della domanda.
 * @param {{label: string}} voce - Campo.
 * @param {string} indicatore - Opzione.
 * @returns {{tipo: 'euro'|'pct'|'media'|'conta'|'indice', suffisso?: string}} Unità.
 */
export function unita(voce, indicatore) {
  const pct = /\(%\)/.test(indicatore);
  if (/in euro/.test(indicatore) || (!pct && /in euro/.test(voce.label))) return { tipo: 'euro' };
  if (/^Numero di occupati$/.test(indicatore)) return { tipo: 'conta' };
  if (/^Indice di ritardo/.test(indicatore)) return { tipo: 'indice' };
  const fonte = /\(medie/.test(indicatore) ? indicatore : (!pct && /\(medie/.test(voce.label) ? voce.label : null);
  if (fonte) {
    const su = /in (\d+)-mi/.exec(fonte);
    const suffisso = su ? `/${su[1]}`
      : /scala 1-10/.test(fonte) ? '/10'
        : /in anni/.test(fonte) ? ' anni'
          : /in mesi/.test(fonte) ? ' mesi'
            : /ore settimanali/.test(fonte) ? ' ore' : '';
    return { tipo: 'media', suffisso };
  }
  return { tipo: 'pct' };
}

const decimali = (n, d) => n.toLocaleString('it-IT', {
  minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: 'always',
});

/**
 * Scrive un valore con la sua unità: 1.572 €, 38,5%, 102,7/110, 4,2 anni.
 * @param {number} valore - Valore del database.
 * @param {ReturnType<typeof unita>} u - Unità.
 * @returns {string} Testo della cella.
 */
export function formattaValore(valore, u) {
  switch (u.tipo) {
    case 'euro': return `${decimali(Math.round(valore), 0)} €`;
    case 'conta': return decimali(valore, 0);
    case 'indice': return valore.toLocaleString('it-IT', { maximumFractionDigits: 2 });
    case 'media': return `${decimali(valore, 1)}${u.suffisso}`;
    default: return `${decimali(valore, 1)}%`;
  }
}

/** Minuscolo e senza accenti, per la ricerca. */
export const normalizza = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Costruisce i campi raggruppati: stessa forma di CONFIG_FILTRI (gruppo ->
 * voci), con le voci copiate e arricchite di `nome`, `macroUfficiale`,
 * `categoriaDi` (categoria di un'opzione spostata) e `cerca` (testo per la ricerca).
 */
function costruisci() {
  const perId = new Map();
  for (const [macro, voci] of Object.entries(UFFICIALE)) {
    for (const v of voci) {
      const ordine = ORDINE_FOGLIO[`${v.indagine}\u0001${v.categoria}`] ?? [];
      const posto = (o) => { const i = ordine.indexOf(o); return i < 0 ? Infinity : i; };
      const indicatori = [...v.indicatori].sort((a, b) => posto(a) - posto(b) || a.localeCompare(b, 'it'));
      perId.set(v.id, {
        ...v, indicatori, macroUfficiale: macro, nome: NOMI[v.id] ?? v.label, categoriaDi: {},
      });
    }
  }

  const arrivi = new Map();
  for (const [da, inizio, a] of SPOSTA) {
    const sorgente = perId.get(da), meta = perId.get(a);
    const ind = sorgente?.indicatori.find((i) => i.startsWith(inizio));
    if (!meta || !ind) { console.warn('presentazione-campi: spostamento non applicato', da, inizio); continue; }
    sorgente.indicatori = sorgente.indicatori.filter((i) => i !== ind);
    if (sorgente.indicatoriSoloCorso?.includes(ind)) {
      sorgente.indicatoriSoloCorso = sorgente.indicatoriSoloCorso.filter((i) => i !== ind);
      meta.indicatoriSoloCorso = [...(meta.indicatoriSoloCorso ?? []), ind];
    }
    meta.categoriaDi[ind] = sorgente.categoriaDi[ind] ?? sorgente.categoria;
    if (!arrivi.has(a)) arrivi.set(a, []);
    arrivi.get(a).push(ind);
  }
  for (const [a, indicatori] of arrivi) {
    const meta = perId.get(a);
    meta.indicatori = [...indicatori, ...meta.indicatori];
  }

  for (const v of perId.values()) {
    const davanti = (i) => (i === 'Totale' ? 0 : MEDIA_IN_TESTA.has(v.id) && /\(medie/.test(i) ? 1 : 2);
    v.indicatori = v.indicatori
      .map((i, n) => [i, n]).sort(([a, x], [b, y]) => davanti(a) - davanti(b) || x - y).map(([i]) => i);
    v.cerca = normalizza([v.nome, v.label, ...v.indicatori.map(nomeOpzione), ...v.indicatori, PAROLE[v.id] ?? ''].join(' '));
  }

  const usati = new Set();
  const campi = {};
  for (const [gruppo, ids] of GRUPPI) {
    campi[gruppo] = ids.filter((id) => perId.has(id)).map((id) => { usati.add(id); return perId.get(id); });
  }
  // Un campo nuovo del generatore che qui non ha posto non sparisce: finisce in coda.
  const resto = [...perId.values()].filter((v) => !usati.has(v.id));
  if (resto.length > 0) {
    console.warn('presentazione-campi: campi senza gruppo', resto.map((v) => v.id));
    campi['Altre domande'] = resto;
  }
  return campi;
}

export const CONFIG_CAMPI = costruisci();
