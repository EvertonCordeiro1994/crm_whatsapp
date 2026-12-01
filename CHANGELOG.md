# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e versionamento [SemVer](https://semver.org/lang/pt-BR/).

## [Não lançado]

## [0.3.1] - 2026-12-01

Primeira versão versionada no git.

### Funcionalidades
- Quadro Kanban com coluna fixa "Leads a tratar" e colunas padrão
- Detecção automática de novas conversas como leads (ignora grupos e conversas já existentes na primeira leitura)
- Botão "+ Conversa atual" para adicionar o chat aberto
- Cards com nome, telefone, última mensagem, valor negociado e anotações
- Arrastar e soltar entre colunas e dentro da coluna
- Criar, renomear, mover e excluir colunas
- Arquivar, restaurar e excluir cards
- Abrir o chat a partir do card (pela lista ou por `wa.me`), com aliases para nomes antigos
- Pesquisa e contador de leads pendentes
- Exportar e importar backup em `.json`
- Formato de dados com versão (`SCHEMA = 2`) para migrações futuras
