using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Lotties.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddBottleLimits : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<short>(
                name: "label_limit_minutes",
                table: "formulas",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "breast_milk_limit_minutes",
                table: "babies",
                type: "smallint",
                nullable: true);

            migrationBuilder.AddColumn<short>(
                name: "formula_limit_minutes",
                table: "babies",
                type: "smallint",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "label_limit_minutes",
                table: "formulas");

            migrationBuilder.DropColumn(
                name: "breast_milk_limit_minutes",
                table: "babies");

            migrationBuilder.DropColumn(
                name: "formula_limit_minutes",
                table: "babies");
        }
    }
}
