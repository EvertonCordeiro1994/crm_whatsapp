# CRM Kanban para WhatsApp Web

Extensão para Chrome (Manifest V3) que adiciona um quadro Kanban de CRM dentro do WhatsApp Web, para organizar e acompanhar a prospecção de leads.

## Funcionalidades (v0.3.1)

- **Quadro Kanban** com a coluna fixa "Leads a tratar" e colunas padrão (1ª, 2ª e 3ª tentativa, Acompanhar, Proposta enviada, Fechado)
- **Detecção automática de leads**: conversas novas que chegam hoje, no topo da lista e que não são grupos viram cards em "Leads a tratar"
- **Adicionar a conversa aberta** com um clique ("+ Conversa atual")
- **Cards** com nome, telefone, última mensagem, valor negociado (R$) e anotações
- **Arrastar e soltar** para mudar de coluna e reordenar
- **Colunas personalizáveis**: criar, renomear (duplo clique), mover e excluir
- **Arquivar / restaurar / excluir** cards
- **Abrir chat** direto do card (pela lista ou pelo link `wa.me`)
- **Pesquisa** nos cards e contador de leads pendentes no botão flutuante
- **Backup**: exportar e importar os dados em `.json`

Os dados ficam salvos localmente no navegador (`chrome.storage.local`), nada é enviado para servidores.

## Estrutura

```
manifest.json   # configuração da extensão
content.js      # toda a lógica e a interface (injetada no WhatsApp Web)
icons/          # ícones 16, 48 e 128 px
```

## Instalação (modo desenvolvedor)

1. Abra `chrome://extensions`
2. Ative o **Modo do desenvolvedor**
3. Clique em **Carregar sem compactação** e selecione esta pasta
4. Abra ou recarregue `https://web.whatsapp.com`

Depois de alterar o código: clique em ↻ (recarregar) na extensão em `chrome://extensions` e recarregue a aba do WhatsApp.

## Manutenção

- Se o WhatsApp mudar o HTML e algo parar de funcionar (detecção, abrir chat, conversa atual), ajuste os seletores no objeto `SEL`, no topo do `content.js`.
- Mudou o formato dos dados salvos? Aumente `SCHEMA` no `content.js` e trate a migração em `normalizeState()`.
- A cada versão: atualize `version` no `manifest.json`, registre no `CHANGELOG.md` e crie uma tag no git (`v0.3.1`, `v0.4.0`...).
